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
  onRenderTask?: (task: pdfjsLib.RenderTask) => void
): Promise<{ cssWidth: number; cssHeight: number }> {
  const page = await pdf.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = targetCssWidth / baseViewport.width;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  const viewport = page.getViewport({ scale: scale * dpr });
  const cssWidth = Math.round(baseViewport.width * scale);
  const cssHeight = Math.round(baseViewport.height * scale);

  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return { cssWidth, cssHeight };

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const renderTask = page.render({
    canvasContext: ctx,
    viewport,
  });
  onRenderTask?.(renderTask);
  await renderTask.promise;

  return { cssWidth, cssHeight };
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
    ctx.globalAlpha = 0.32;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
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
  docScale = 1
): Promise<void> {
  const response = await fetch(pdfUrl);
  if (!response.ok) {
    throw new Error('Failed to fetch PDF for export');
  }
  const pdfBytes = await response.arrayBuffer();
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pages = pdfDoc.getPages();

  for (let i = 0; i < pages.length; i++) {
    const pageNum = i + 1;
    const strokes = strokesByPage[String(pageNum)];
    if (!strokes || strokes.length === 0) continue;

    const page = pages[i];
    const { width, height } = page.getSize();

    // Render strokes at 2x resolution for crisp export
    const exportScale = 2;
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(width * exportScale);
    offscreen.height = Math.round(height * exportScale);

    // Map stage-normalized coordinates back to PDF-normalized coordinates if docScale < 1
    const safeScale = Math.max(0.55, Math.min(1, docScale || 1));
    const mappedStrokes =
      safeScale < 0.999
        ? strokes.map((s) => ({
            ...s,
            size: s.size / safeScale,
            points: s.points.map((p) => ({
              x: (p.x - 0.5) / safeScale + 0.5,
              y: (p.y - 0.5) / safeScale + 0.5,
            })),
          }))
        : strokes;

    renderStrokesToCanvas(offscreen, mappedStrokes);

    const pngDataUrl = offscreen.toDataURL('image/png');
    const pngBytes = await fetch(pngDataUrl).then((r) => r.arrayBuffer());
    const pngImage = await pdfDoc.embedPng(pngBytes);

    page.drawImage(pngImage, {
      x: 0,
      y: 0,
      width,
      height,
    });
  }

  const outBytes = await pdfDoc.save();
  const blob = new Blob([outBytes.slice().buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  const baseName = originalFileName.replace(/\.pdf$/i, '');
  link.href = url;
  link.download = `${baseName}-annotated.pdf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
