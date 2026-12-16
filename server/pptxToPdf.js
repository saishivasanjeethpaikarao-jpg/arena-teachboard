import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

function decodeXmlEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function hexToRgb(hex) {
  if (!hex || !/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

function parseXfrm(blockXml) {
  const xfrmMatch = blockXml.match(/<a:xfrm[^>]*>([\s\S]*?)<\/a:xfrm>/);
  if (!xfrmMatch) return null;
  const offMatch = xfrmMatch[1].match(/<a:off\b[^>]*x="(-?\d+)"[^>]*y="(-?\d+)"/);
  const extMatch = xfrmMatch[1].match(/<a:ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
  if (!offMatch || !extMatch) return null;
  return {
    x: Number(offMatch[1]),
    y: Number(offMatch[2]),
    w: Number(extMatch[1]),
    h: Number(extMatch[2]),
  };
}

function extractParagraphsWithStyle(spXml) {
  const paragraphs = [];
  const pMatches = spXml.match(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g) || [];

  for (const pXml of pMatches) {
    const rMatches = pXml.match(/<a:r\b[^>]*>[\s\S]*?<\/a:r>/g) || [];
    let fullText = '';
    let fontSizePt = null;
    let isBold = false;
    let colorHex = null;

    if (rMatches.length > 0) {
      for (const rXml of rMatches) {
        const tMatch = rXml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/);
        if (tMatch) {
          fullText += decodeXmlEntities(tMatch[1]);
        }
        if (fontSizePt === null) {
          const szMatch = rXml.match(/\bsz="(\d+)"/);
          if (szMatch) fontSizePt = Number(szMatch[1]) / 100;
        }
        if (!isBold && /\bb="1"/.test(rXml)) {
          isBold = true;
        }
        if (!colorHex) {
          const clrMatch = rXml.match(/<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/);
          if (clrMatch) colorHex = clrMatch[1];
        }
      }
    } else {
      const tMatches = pXml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g) || [];
      fullText = tMatches
        .map((t) => decodeXmlEntities(t.replace(/<[^>]+>/g, '')))
        .join('');
    }

    const cleaned = fullText.trim();
    if (cleaned) {
      paragraphs.push({
        text: cleaned,
        fontSize: fontSizePt ? Math.max(10, Math.min(44, fontSizePt)) : 18,
        bold: isBold,
        color: hexToRgb(colorHex),
      });
    }
  }
  return paragraphs;
}

const sanitizeWinAnsi = (s) => String(s).replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
function wrapText(text, font, fontSize, maxWidth) {
  const words = sanitizeWinAnsi(text).split(/\s+/);
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    const width = font.widthOfTextAtSize(candidate, fontSize);
    if (width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function convertPptxToPdf(pptxBuffer) {
  const zip = await JSZip.loadAsync(pptxBuffer);
  const entries = Object.values(zip.files);
  if (entries.length > 2000) throw new Error('PPTX has too many files.');
  let uncompressed = 0;
  for (const e of entries) {
    uncompressed += e._data?.uncompressedSize || 0;
    if (uncompressed > 300 * 1024 * 1024) throw new Error('PPTX expands too large.');
  }

  // Read presentation slide size in EMUs (defaults to 16:9 12192000 x 6858000)
  let sldCx = 12192000;
  let sldCy = 6858000;
  if (zip.files['ppt/presentation.xml']) {
    const presXml = await zip.files['ppt/presentation.xml'].async('string');
    const szMatch = presXml.match(/<p:sldSz\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
    if (szMatch) {
      sldCx = Number(szMatch[1]) || sldCx;
      sldCy = Number(szMatch[2]) || sldCy;
    }
  }

  let slideEntries = Object.keys(zip.files)
    .map((name) => {
      const match = name.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
      return match ? { name, num: Number(match[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.num - b.num);
  // True presentation order from presentation.xml + rels (reordered decks).
  try {
    const presXml = zip.files['ppt/presentation.xml'] ? await zip.files['ppt/presentation.xml'].async('string') : '';
    const relsXml = zip.files['ppt/_rels/presentation.xml.rels'] ? await zip.files['ppt/_rels/presentation.xml.rels'].async('string') : '';
    const relMap = {};
    for (const m of relsXml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) relMap[m[1]] = m[2];
    const ordered = [];
    for (const m of presXml.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"[^>]*>/g)) {
      const target = relMap[m[1]];
      if (!target) continue;
      const name = target.startsWith('ppt/') ? target : `ppt/${target.replace(/^\//, '')}`;
      const num = Number(name.match(/slide(\d+)\.xml$/i)?.[1]);
      if (zip.files[name] && num) ordered.push({ name, num });
    }
    if (ordered.length) slideEntries = ordered;
  } catch { /* fall back to filename order */ }
  if (slideEntries.length > 300) throw new Error('PPTX has too many slides (max 300).');

  if (slideEntries.length === 0) {
    throw new Error('No slides found in this PPTX file.');
  }

  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  // High-resolution vector page size preserving slide aspect ratio (e.g. 960 x 540 for 16:9)
  const PAGE_W = 960;
  const PAGE_H = Math.round(PAGE_W * (sldCy / sldCx));
  const scaleX = PAGE_W / sldCx;
  const scaleY = PAGE_H / sldCy;

  for (const entry of slideEntries) {
    const xml = await zip.files[entry.name].async('string');
    const page = pdfDoc.addPage([PAGE_W, PAGE_H]);

    // Parse optional solid slide background color
    let bgColor = rgb(1, 1, 1);
    const bgMatch = xml.match(/<p:bg>([\s\S]*?)<\/p:bg>/);
    if (bgMatch) {
      const clr = bgMatch[1].match(/<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/);
      if (clr) {
        bgColor = hexToRgb(clr[1]) || bgColor;
      }
    }

    page.drawRectangle({
      x: 0,
      y: 0,
      width: PAGE_W,
      height: PAGE_H,
      color: bgColor,
    });

    // Load relationships for slide images
    const relMap = {};
    const relsPath = `ppt/slides/_rels/slide${entry.num}.xml.rels`;
    if (zip.files[relsPath]) {
      const relsXml = await zip.files[relsPath].async('string');
      const relMatches =
        relsXml.match(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g) || [];
      for (const relTag of relMatches) {
        const idM = relTag.match(/Id="([^"]+)"/);
        const tgtM = relTag.match(/Target="([^"]+)"/);
        if (idM && tgtM) {
          relMap[idM[1]] = tgtM[1].replace(/^\.\.\//, 'ppt/');
        }
      }
    }

    // 1. Draw positioned pictures (<p:pic>)
    const picBlocks = xml.match(/<p:pic\b[\s\S]*?<\/p:pic>/g) || [];
    for (const picXml of picBlocks) {
      const embedMatch = picXml.match(/r:embed="([^"]+)"/);
      if (!embedMatch) continue;
      const mediaPath = relMap[embedMatch[1]];
      if (!mediaPath || !zip.files[mediaPath]) continue;
      if (!/\.(png|jpe?g)$/i.test(mediaPath)) continue;

      try {
        const imgBytes = await zip.files[mediaPath].async('uint8array');
        const img = mediaPath.toLowerCase().endsWith('.png')
          ? await pdfDoc.embedPng(imgBytes)
          : await pdfDoc.embedJpg(imgBytes);

        const box = parseXfrm(picXml);
        if (box && box.w > 0 && box.h > 0) {
          const x = box.x * scaleX;
          const w = box.w * scaleX;
          const h = box.h * scaleY;
          const y = PAGE_H - box.y * scaleY - h;
          page.drawImage(img, { x, y, width: w, height: h });
        }
      } catch {
        // Skip unsupported image formats gracefully
      }
    }

    // 2. Draw positioned text shapes (<p:sp>)
    const spBlocks = xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) || [];
    let drewAnyPositioned = false;
    const unpositionedParas = [];

    for (const spXml of spBlocks) {
      const paras = extractParagraphsWithStyle(spXml);
      if (paras.length === 0) continue;

      const box = parseXfrm(spXml);
      if (!box || box.w <= 0 || box.h <= 0) {
        unpositionedParas.push(...paras);
        continue;
      }

      drewAnyPositioned = true;
      const boxX = Math.max(16, box.x * scaleX);
      const boxW = Math.min(PAGE_W - boxX - 16, Math.max(80, box.w * scaleX));
      const boxTopY = PAGE_H - box.y * scaleY;
      const boxBottomY = Math.max(12, boxTopY - box.h * scaleY);

      // Optional solid shape fill
      const spPrMatch = spXml.match(/<p:spPr>([\s\S]*?)<\/p:spPr>/);
      if (spPrMatch) {
        const fillClr = spPrMatch[1].match(
          /<a:solidFill>\s*<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/
        );
        if (fillClr) {
          const c = hexToRgb(fillClr[1]);
          if (c) {
            page.drawRectangle({
              x: boxX,
              y: boxBottomY,
              width: boxW,
              height: boxTopY - boxBottomY,
              color: c,
            });
          }
        }
      }

      let cursorY = boxTopY - 20;
      for (const p of paras) {
        if (cursorY < boxBottomY) break;
        const font = p.bold ? fontBold : fontRegular;
        const fSize = Math.max(10, Math.min(36, p.fontSize * (PAGE_W / 960)));
        const lineH = fSize * 1.32;
        const lines = wrapText(p.text, font, fSize, boxW - 12);

        for (const line of lines) {
          if (cursorY < boxBottomY) break;
          const safeLine = line.replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
          page.drawText(safeLine, {
            x: boxX + 6,
            y: cursorY,
            size: fSize,
            font,
            color: p.color || rgb(0.08, 0.1, 0.16),
          });
          cursorY -= lineH;
        }
        cursorY -= 6;
      }
    }

    // Fallback for slides whose placeholders inherit positions from slideLayout/master
    if (!drewAnyPositioned || unpositionedParas.length > 0) {
      const list = unpositionedParas.length > 0 ? unpositionedParas : [];
      let cursorY = PAGE_H - 64;
      list.forEach((p, idx) => {
        if (cursorY < 48) return;
        const isTitle = idx === 0 && !drewAnyPositioned;
        const font = isTitle || p.bold ? fontBold : fontRegular;
        const fSize = isTitle ? 28 : Math.min(22, p.fontSize);
        const lines = wrapText(p.text, font, fSize, PAGE_W - 112);
        for (const line of lines) {
          if (cursorY < 48) break;
          const safeLine = line.replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
          page.drawText(safeLine, {
            x: 56,
            y: cursorY,
            size: fSize,
            font,
            color: p.color || rgb(0.12, 0.16, 0.24),
          });
          cursorY -= fSize * 1.35;
        }
        cursorY -= isTitle ? 16 : 8;
      });
    }
  }

  const outBytes = await pdfDoc.save();
  return Buffer.from(outBytes);
}
