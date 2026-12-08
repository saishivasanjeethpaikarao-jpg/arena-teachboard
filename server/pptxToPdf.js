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

function extractParagraphsFromSlideXml(xml) {
  const paragraphs = [];
  const pMatches = xml.match(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g) || [];
  for (const pXml of pMatches) {
    const tMatches = pXml.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g) || [];
    const text = tMatches
      .map((t) => decodeXmlEntities(t.replace(/<[^>]+>/g, '')))
      .join('')
      .trim();
    if (text) {
      paragraphs.push(text);
    }
  }
  return paragraphs;
}

function wrapText(text, font, fontSize, maxWidth) {
  const words = text.split(/\s+/);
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

  const slideEntries = Object.keys(zip.files)
    .map((name) => {
      const match = name.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
      return match ? { name, num: Number(match[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.num - b.num);

  if (slideEntries.length === 0) {
    throw new Error('No slides found in this PPTX file.');
  }

  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const PAGE_W = 960;
  const PAGE_H = 540;
  const MARGIN_X = 56;
  const MAX_TEXT_W = PAGE_W - MARGIN_X * 2;

  for (const entry of slideEntries) {
    const xml = await zip.files[entry.name].async('string');
    const paragraphs = extractParagraphsFromSlideXml(xml);

    const page = pdfDoc.addPage([PAGE_W, PAGE_H]);

    // Clean white slide background with subtle Arena AI top accent bar
    page.drawRectangle({
      x: 0,
      y: 0,
      width: PAGE_W,
      height: PAGE_H,
      color: rgb(1, 1, 1),
    });
    page.drawRectangle({
      x: 0,
      y: PAGE_H - 6,
      width: PAGE_W,
      height: 6,
      color: rgb(0.494, 0.012, 0.988), // #7E03FC
    });

    // Try embedding first image referenced in slide rels (if PNG/JPG)
    let hasImage = false;
    const relsPath = `ppt/slides/_rels/slide${entry.num}.xml.rels`;
    if (zip.files[relsPath]) {
      const relsXml = await zip.files[relsPath].async('string');
      const targetMatch = relsXml.match(/Target="\.\.\/media\/([^"]+\.(?:png|jpe?g))"/i);
      if (targetMatch) {
        const mediaPath = `ppt/media/${targetMatch[1]}`;
        if (zip.files[mediaPath]) {
          try {
            const imgBytes = await zip.files[mediaPath].async('uint8array');
            const img = mediaPath.toLowerCase().endsWith('.png')
              ? await pdfDoc.embedPng(imgBytes)
              : await pdfDoc.embedJpg(imgBytes);
            const maxImgW = 340;
            const maxImgH = 300;
            const scale = Math.min(maxImgW / img.width, maxImgH / img.height, 1);
            const drawW = img.width * scale;
            const drawH = img.height * scale;
            page.drawImage(img, {
              x: PAGE_W - MARGIN_X - drawW,
              y: (PAGE_H - drawH) / 2,
              width: drawW,
              height: drawH,
            });
            hasImage = true;
          } catch {
            // Skip unsupported image formats gracefully
          }
        }
      }
    }

    const textWidthLimit = hasImage ? MAX_TEXT_W - 360 : MAX_TEXT_W;
    let cursorY = PAGE_H - 68;

    paragraphs.forEach((para, idx) => {
      if (cursorY < 56) return;
      const isTitle = idx === 0;
      const font = isTitle ? fontBold : fontRegular;
      const fontSize = isTitle ? 28 : 18;
      const lineHeight = isTitle ? 36 : 26;
      const displayPara = isTitle ? para : `• ${para}`;

      const lines = wrapText(displayPara, font, fontSize, textWidthLimit);
      for (const line of lines) {
        if (cursorY < 56) break;
        // Strip characters outside WinAnsi so pdf-lib standard font never throws
        const safeLine = line.replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
        page.drawText(safeLine, {
          x: MARGIN_X,
          y: cursorY,
          size: fontSize,
          font,
          color: isTitle ? rgb(0.06, 0.09, 0.16) : rgb(0.2, 0.25, 0.33),
        });
        cursorY -= lineHeight;
      }
      cursorY -= isTitle ? 18 : 10;
    });

    // Slide number footer
    page.drawText(`Slide ${entry.num} of ${slideEntries.length}`, {
      x: MARGIN_X,
      y: 22,
      size: 11,
      font: fontRegular,
      color: rgb(0.58, 0.64, 0.72),
    });
  }

  const outBytes = await pdfDoc.save();
  return Buffer.from(outBytes);
}
