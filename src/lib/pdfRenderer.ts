import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import type { Stroke } from '../types';

// Bundle worker locally with Vite so there are no external CDN failures
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

export type PDFDocProxy = pdfjsLib.PDFDocumentProxy;

export async function loadPdfDocument(url: string): Promise<PDFDocProxy> {
  const loadingTask = pdfjsLib.getDocument({
    url,
    withCredentials: false,
    rangeChunkSize: 65536,
    disableAutoFetch: true,
    disableStream: false,
  });
  return await loadingTask.promise;
}

export async function renderPdfPageToCanvas(
  pdf: PDFDocProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  targetCssWidth: number,
  onRenderTask?: (task: pdfjsLib.RenderTask) => void,
  minPixelWidth = 1600,
  // extraScale multiplies the raster resolution without changing the CSS size:
  // pass the settled zoom level so a zoomed-in page re-rasters crystal clear
  // instead of just stretching the 100% image (which looks blurry).
  extraScale = 1
): Promise<{ cssWidth: number; cssHeight: number }> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = targetCssWidth / baseViewport.width;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const desiredPixelWidth = Math.min(
    5120,
    Math.max(minPixelWidth, Math.round(targetCssWidth * dpr * extraScale))
  );
  const renderScale = desiredPixelWidth / baseViewport.width;

  const viewport = page.getViewport({ scale: renderScale });
  const cssWidth = Math.round(baseViewport.width * scale);
  const cssHeight = Math.round(baseViewport.height * scale);

  // Render offscreen first, then swap in one synchronous step. Resizing the
  // visible canvas before rendering used to blank the page until the new
  // raster finished — a visible flash after every settled zoom.
  const offscreen = document.createElement('canvas');
  offscreen.width = Math.round(viewport.width);
  offscreen.height = Math.round(viewport.height);
  const offCtx = offscreen.getContext('2d');
  if (!offCtx) return { cssWidth, cssHeight };
  offCtx.imageSmoothingEnabled = true;
  offCtx.imageSmoothingQuality = 'high';
  const renderTask = page.render({
    canvasContext: offCtx,
    viewport,
  });
  onRenderTask?.(renderTask);
  await renderTask.promise;

  canvas.width = offscreen.width;
  canvas.height = offscreen.height;
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(offscreen, 0, 0);
  }

  return { cssWidth, cssHeight };
}

export async function prefetchPdfPage(pdf: PDFDocProxy, pageNumber: number): Promise<void> {
  if (pageNumber < 1 || pageNumber > pdf.numPages) return;
  try {
    await pdf.getPage(pageNumber);
  } catch {
    // Non-fatal prefetch
  }
}

export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  canvasWidth: number,
  canvasHeight: number
) {
  if (!stroke.points || stroke.points.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const lineWidth = Math.max(1.5, stroke.size * canvasWidth);
  ctx.lineWidth = lineWidth;

  if (stroke.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    ctx.fillStyle = 'rgba(0,0,0,1)';
  } else if (stroke.tool === 'highlighter') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = stroke.opacity ?? 0.32;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = stroke.opacity ?? 1;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
  }

  const pts = stroke.points;
  if (pts.length === 1) {
    const p = pts[0];
    ctx.beginPath();
    ctx.arc(p.x * canvasWidth, p.y * canvasHeight, lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(pts[0].x * canvasWidth, pts[0].y * canvasHeight);

  for (let i = 1; i < pts.length - 1; i++) {
    const midX = ((pts[i].x + pts[i + 1].x) / 2) * canvasWidth;
    const midY = ((pts[i].y + pts[i + 1].y) / 2) * canvasHeight;
    ctx.quadraticCurveTo(
      pts[i].x * canvasWidth,
      pts[i].y * canvasHeight,
      midX,
      midY
    );
  }

  const last = pts[pts.length - 1];
  ctx.lineTo(last.x * canvasWidth, last.y * canvasHeight);
  ctx.stroke();
  ctx.restore();
}

export function renderStrokesToCanvas(
  canvas: HTMLCanvasElement,
  strokes: Stroke[],
  activeStrokes: Stroke[] = []
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  for (const stroke of strokes) {
    drawStroke(ctx, stroke, canvas.width, canvas.height);
  }
  for (const activeStroke of activeStrokes) {
    drawStroke(ctx, activeStroke, canvas.width, canvas.height);
  }
}

export async function exportAnnotatedPdf(
  pdfUrl: string,
  strokesByPage: Record<string, Stroke[]>,
  originalFileName: string,
  docScale = 0.85
): Promise<void> {
  const response = await fetch(pdfUrl);
  if (!response.ok) {
    throw new Error('Failed to fetch PDF for export');
  }
  const pdfBytes = await response.arrayBuffer();
  const srcDoc = await PDFDocument.load(pdfBytes);
  const safeScale = Math.max(0.55, Math.min(1, docScale || 0.85));
  const isFullSlide = safeScale >= 0.99;

  if (isFullSlide) {
    const pages = srcDoc.getPages();
    for (let i = 0; i < pages.length; i++) {
      const strokes = strokesByPage[String(i + 1)];
      if (!strokes || strokes.length === 0) continue;

      const page = pages[i];
      const { width, height } = page.getSize();
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.round(width * 2);
      offscreen.height = Math.round(height * 2);
      renderStrokesToCanvas(offscreen, strokes);

      const pngBytes = await fetch(offscreen.toDataURL('image/png')).then((r) => r.arrayBuffer());
      const pngImage = await srcDoc.embedPng(pngBytes);
      page.drawImage(pngImage, { x: 0, y: 0, width, height });
    }

    const outBytes = await srcDoc.save();
    const blob = new Blob([outBytes.slice().buffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${originalFileName.replace(/\.(pdf|pptx)$/i, '')}-annotated.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return;
  }

  // On Canvas mode: preserve both the centered locked PDF and all rough-work notes in side margins on 16:9 pages
  const outDoc = await PDFDocument.create();
  const srcPages = srcDoc.getPages();
  const STAGE_W = 1280;
  const STAGE_H = 720;

  for (let i = 0; i < srcPages.length; i++) {
    const srcPage = srcPages[i];
    const { width: pW, height: pH } = srcPage.getSize();
    const pdfAspect = pW / pH;

    let drawW = STAGE_W * safeScale;
    let drawH = drawW / pdfAspect;
    const maxH = STAGE_H * Math.min(0.92, safeScale + 0.06);
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * pdfAspect;
    }

    const outPage = outDoc.addPage([STAGE_W, STAGE_H]);
    const embeddedPage = await outDoc.embedPage(srcPage);
    outPage.drawPage(embeddedPage, {
      x: (STAGE_W - drawW) / 2,
      y: (STAGE_H - drawH) / 2,
      width: drawW,
      height: drawH,
    });

    const strokes = strokesByPage[String(i + 1)];
    if (strokes && strokes.length > 0) {
      const offscreen = document.createElement('canvas');
      offscreen.width = STAGE_W * 2;
      offscreen.height = STAGE_H * 2;
      renderStrokesToCanvas(offscreen, strokes);

      const pngBytes = await fetch(offscreen.toDataURL('image/png')).then((r) => r.arrayBuffer());
      const pngImage = await outDoc.embedPng(pngBytes);
      outPage.drawImage(pngImage, { x: 0, y: 0, width: STAGE_W, height: STAGE_H });
    }
  }

  const outBytes = await outDoc.save();
  const blob = new Blob([outBytes.slice().buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${originalFileName.replace(/\.(pdf|pptx)$/i, '')}-annotated.pdf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
