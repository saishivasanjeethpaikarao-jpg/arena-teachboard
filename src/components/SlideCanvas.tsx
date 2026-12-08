import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Lock } from 'lucide-react';
import type { PDFDocProxy } from '../lib/pdfRenderer';
import { renderPdfPageToCanvas, renderStrokesToCanvas } from '../lib/pdfRenderer';
import type { CanvasSettings, Point, Stroke, StrokeTool } from '../types';

interface SlideCanvasProps {
  pdf: PDFDocProxy | null;
  pageNumber: number;
  strokes: Stroke[];
  remoteActiveStrokes: Stroke[];
  canvasSettings?: CanvasSettings;
  laserPoint?: Point | null;
  interactive?: boolean;
  tool?: StrokeTool;
  color?: string;
  strokeSize?: number;
  onStrokeStart?: (stroke: Stroke) => void;
  onStrokePoints?: (strokeId: string, points: Point[]) => void;
  onStrokeEnd?: (stroke: Stroke) => void;
  onLaserMove?: (point: Point) => void;
  onLaserEnd?: () => void;
}

const DEFAULT_CANVAS_SETTINGS: CanvasSettings = {
  pattern: 'grid',
  spacing: 32,
  boardColor: 'auto',
  docScale: 0.9,
};

function getPatternStyle(settings: CanvasSettings): React.CSSProperties {
  const s = Math.max(16, Math.min(64, settings.spacing || 32));
  const isDark =
    settings.pattern === 'blackboard' ||
    settings.boardColor === '#162822' ||
    settings.boardColor === '#0F172A';

  const bg =
    settings.boardColor && settings.boardColor !== 'auto'
      ? settings.boardColor
      : settings.pattern === 'blackboard'
        ? '#162822'
        : '#ffffff';

  const lineColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(148,163,184,0.28)';
  const graphColor = isDark ? 'rgba(147,197,253,0.12)' : 'rgba(147,197,253,0.38)';

  switch (settings.pattern) {
    case 'grid':
      return {
        backgroundColor: bg,
        backgroundImage: `linear-gradient(to right, ${lineColor} 1px, transparent 1px), linear-gradient(to bottom, ${lineColor} 1px, transparent 1px)`,
        backgroundSize: `${s}px ${s}px`,
      };
    case 'graph':
      return {
        backgroundColor: bg,
        backgroundImage: `linear-gradient(to right, ${graphColor} 1px, transparent 1px), linear-gradient(to bottom, ${graphColor} 1px, transparent 1px)`,
        backgroundSize: `${s}px ${s}px`,
      };
    case 'dots':
      return {
        backgroundColor: bg,
        backgroundImage: `radial-gradient(${
          isDark ? 'rgba(255,255,255,0.22)' : 'rgba(100,116,139,0.35)'
        } 1.3px, transparent 1.3px)`,
        backgroundSize: `${s}px ${s}px`,
      };
    case 'ruled':
      return {
        backgroundColor: bg,
        backgroundImage: `linear-gradient(to bottom, transparent ${s - 1}px, ${lineColor} ${s}px)`,
        backgroundSize: `100% ${s}px`,
      };
    case 'blackboard':
    case 'plain':
    default:
      return { backgroundColor: bg };
  }
}

export const SlideCanvas: React.FC<SlideCanvasProps> = ({
  pdf,
  pageNumber,
  strokes,
  remoteActiveStrokes,
  canvasSettings = DEFAULT_CANVAS_SETTINGS,
  laserPoint = null,
  interactive = false,
  tool = 'pen',
  color = '#7E03FC',
  strokeSize,
  onStrokeStart,
  onStrokePoints,
  onStrokeEnd,
  onLaserMove,
  onLaserEnd,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);

  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const activeStrokeRef = useRef<Stroke | null>(null);
  const isLaserActiveRef = useRef(false);
  const pendingPointsRef = useRef<Point[]>([]);
  const batchTimerRef = useRef<number | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);

  const docScale = Math.max(0.55, Math.min(1, canvasSettings.docScale ?? 0.9));

  // Observe container size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      setContainerSize({ width: rect.width, height: rect.height });
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Compute outer stage size (16:9 or matching page aspect) and render locked PDF centered at docScale
  useEffect(() => {
    let cancelled = false;

    async function renderPage() {
      if (!pdf || !bgCanvasRef.current || containerSize.width === 0 || containerSize.height === 0) {
        return;
      }

      const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
      const page = await pdf.getPage(safePage);
      if (cancelled) return;

      const baseViewport = page.getViewport({ scale: 1 });
      const aspect = baseViewport.width / baseViewport.height;

      // Stage fills the available container cleanly while preserving aspect
      let fitStageW = containerSize.width;
      let fitStageH = fitStageW / aspect;
      if (fitStageH > containerSize.height) {
        fitStageH = containerSize.height;
        fitStageW = fitStageH * aspect;
      }

      fitStageW = Math.max(120, Math.floor(fitStageW));
      fitStageH = Math.max(120, Math.floor(fitStageH));

      const pdfTargetW = Math.max(100, Math.floor(fitStageW * docScale));

      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        renderTaskRef.current = null;
      }

      await renderPdfPageToCanvas(
        pdf,
        safePage,
        bgCanvasRef.current,
        pdfTargetW,
        (task) => {
          renderTaskRef.current = task;
        }
      );

      if (cancelled) return;
      setStageSize({ width: fitStageW, height: fitStageH });

      // Full-stage annotation canvas covers both the locked PDF and the margin around it
      if (drawCanvasRef.current) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        drawCanvasRef.current.width = Math.round(fitStageW * dpr);
        drawCanvasRef.current.height = Math.round(fitStageH * dpr);
        drawCanvasRef.current.style.width = `${fitStageW}px`;
        drawCanvasRef.current.style.height = `${fitStageH}px`;
      }
    }

    renderPage().catch((err) => {
      if (err?.name !== 'RenderingCancelledException') {
        console.error(err);
      }
    });
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
    };
  }, [pdf, pageNumber, containerSize, docScale]);

  // Redraw annotation layer whenever strokes, remoteActiveStrokes, or stageSize changes
  useEffect(() => {
    if (!drawCanvasRef.current || stageSize.width === 0) return;
    const activeList = activeStrokeRef.current
      ? [...remoteActiveStrokes, activeStrokeRef.current]
      : remoteActiveStrokes;
    renderStrokesToCanvas(drawCanvasRef.current, strokes, activeList);
  }, [strokes, remoteActiveStrokes, stageSize]);

  const getNormalizedPoint = useCallback((e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  }, []);

  const flushPoints = useCallback(() => {
    if (batchTimerRef.current !== null) {
      window.clearTimeout(batchTimerRef.current);
      batchTimerRef.current = null;
    }
    if (activeStrokeRef.current && pendingPointsRef.current.length > 0) {
      onStrokePoints?.(activeStrokeRef.current.id, [...pendingPointsRef.current]);
      pendingPointsRef.current = [];
    }
  }, [onStrokePoints]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !drawCanvasRef.current) return;
    e.preventDefault();
    drawCanvasRef.current.setPointerCapture(e.pointerId);

    const pt = getNormalizedPoint(e);

    if (tool === 'laser') {
      isLaserActiveRef.current = true;
      onLaserMove?.(pt);
      return;
    }

    const defaultSize =
      strokeSize ?? (tool === 'highlighter' ? 0.026 : tool === 'eraser' ? 0.032 : 0.0045);

    const newStroke: Stroke = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      tool,
      color,
      size: defaultSize,
      points: [pt],
    };

    activeStrokeRef.current = newStroke;
    pendingPointsRef.current = [];
    renderStrokesToCanvas(drawCanvasRef.current, strokes, [
      ...remoteActiveStrokes,
      newStroke,
    ]);
    onStrokeStart?.(newStroke);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !drawCanvasRef.current) return;

    if (isLaserActiveRef.current && tool === 'laser') {
      e.preventDefault();
      onLaserMove?.(getNormalizedPoint(e));
      return;
    }

    if (!activeStrokeRef.current) return;
    e.preventDefault();

    const pt = getNormalizedPoint(e);
    const pts = activeStrokeRef.current.points;
    const prev = pts[pts.length - 1];

    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.0015) return;

    pts.push(pt);
    pendingPointsRef.current.push(pt);
    renderStrokesToCanvas(drawCanvasRef.current, strokes, [
      ...remoteActiveStrokes,
      activeStrokeRef.current,
    ]);

    if (batchTimerRef.current === null) {
      batchTimerRef.current = window.setTimeout(flushPoints, 20);
    }
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !drawCanvasRef.current) return;

    try {
      drawCanvasRef.current.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if already released
    }

    if (isLaserActiveRef.current) {
      isLaserActiveRef.current = false;
      onLaserEnd?.();
      return;
    }

    if (!activeStrokeRef.current) return;
    e.preventDefault();

    flushPoints();
    const completed = activeStrokeRef.current;
    activeStrokeRef.current = null;
    onStrokeEnd?.(completed);
  };

  const patternStyle = getPatternStyle(canvasSettings);

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
    >
      {pdf ? (
        <div
          className="relative flex items-center justify-center overflow-hidden rounded-xl shadow-xl ring-1 ring-slate-900/10"
          style={{
            width: stageSize.width || 'auto',
            height: stageSize.height || 'auto',
            ...patternStyle,
          }}
        >
          {/* Centered Locked PDF/PPTX Document Layer */}
          <div
            className={`relative transition-all ${
              docScale < 0.99
                ? 'rounded-md border border-dashed border-slate-400/70 shadow-lg'
                : ''
            }`}
          >
            {docScale < 0.99 && (
              <div className="pointer-events-none absolute -top-6 left-0 inline-flex items-center gap-1 rounded-md bg-slate-800/85 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                <Lock className="h-2.5 w-2.5 text-amber-400" />
                Locked
              </div>
            )}
            <canvas
              ref={bgCanvasRef}
              className="pointer-events-none block select-none rounded-sm bg-white"
            />
          </div>

          {/* Full-Stage Annotation Layer (covers locked doc + surrounding margin) */}
          <canvas
            ref={drawCanvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            className={`absolute inset-0 block ${
              interactive
                ? 'touch-draw-surface cursor-crosshair'
                : 'pointer-events-none'
            }`}
          />

          {/* Live Laser Pointer Overlay */}
          {laserPoint && (
            <div
              className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `${laserPoint.x * 100}%`,
                top: `${laserPoint.y * 100}%`,
              }}
            >
              <span className="absolute -inset-2.5 animate-ping rounded-full bg-red-500/45" />
              <span className="relative block h-4 w-4 rounded-full border-2 border-white bg-red-500 shadow-[0_0_14px_rgba(239,68,68,0.95)]" />
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
