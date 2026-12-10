import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Lock } from 'lucide-react';
import type { PDFDocProxy } from '../lib/pdfRenderer';
import {
  prefetchPdfPage,
  renderPdfPageToCanvas,
  renderStrokesToCanvas,
} from '../lib/pdfRenderer';
import type { CanvasSettings, Point, Stroke, StrokeTool, ViewportState } from '../types';

interface SlideCanvasProps {
  pdf: PDFDocProxy | null;
  pageNumber: number;
  strokes: Stroke[];
  remoteActiveStrokes: Stroke[];
  canvasSettings?: CanvasSettings;
  viewport?: ViewportState;
  laserPoint?: Point | null;
  interactive?: boolean;
  allowPanOnDrag?: boolean;
  tool?: StrokeTool;
  color?: string;
  strokeSize?: number;
  onStrokeStart?: (stroke: Stroke) => void;
  onStrokePoints?: (strokeId: string, points: Point[]) => void;
  onStrokeEnd?: (stroke: Stroke) => void;
  onLaserMove?: (point: Point) => void;
  onLaserEnd?: () => void;
  onViewportChange?: (next: ViewportState | ((prev: ViewportState) => ViewportState)) => void;
}

const DEFAULT_CANVAS_SETTINGS: CanvasSettings = {
  pattern: 'grid',
  spacing: 32,
  boardColor: 'auto',
  docScale: 0.85,
  layoutMode: 'continuous',
};

const DEFAULT_VIEWPORT: ViewportState = { zoom: 1, panX: 0, panY: 0 };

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
  viewport = DEFAULT_VIEWPORT,
  laserPoint = null,
  interactive = false,
  allowPanOnDrag = false,
  tool = 'pen',
  color = '#7E03FC',
  strokeSize,
  onStrokeStart,
  onStrokePoints,
  onStrokeEnd,
  onLaserMove,
  onLaserEnd,
  onViewportChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);

  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const activeStrokeRef = useRef<Stroke | null>(null);
  const isLaserActiveRef = useRef(false);
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(
    null
  );
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const pendingPointsRef = useRef<Point[]>([]);
  const batchTimerRef = useRef<number | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);

  // Zoom the user has settled on (300ms after the pinch/wheel stops). The PDF
  // re-rasters at this zoom so it stays crystal clear when zoomed in.
  const [settledZoom, setSettledZoom] = useState(1);
  const zoomSettleTimerRef = useRef<number | null>(null);
  // Coalesced pinch/wheel zoom: only the latest zoom per animation frame
  // reaches the viewport, instead of one update per touchmove.
  const pendingZoomRef = useRef<number | null>(null);
  const zoomRafRef = useRef<number | null>(null);

  const docScale = Math.max(0.55, Math.min(1, canvasSettings.docScale ?? 0.85));
  const isFullSlide = docScale >= 0.99;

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

  // Track the settled zoom: 300ms after the user stops pinching/wheeling, the
  // zoom is "settled" and the PDF re-rasters at that level. Nothing re-renders
  // during the gesture itself, so the pinch stays smooth.
  useEffect(() => {
    if (zoomSettleTimerRef.current !== null) {
      window.clearTimeout(zoomSettleTimerRef.current);
    }
    zoomSettleTimerRef.current = window.setTimeout(() => {
      zoomSettleTimerRef.current = null;
      setSettledZoom(viewport.zoom);
    }, 300);
    return () => {
      if (zoomSettleTimerRef.current !== null) {
        window.clearTimeout(zoomSettleTimerRef.current);
      }
    };
  }, [viewport.zoom]);

  // Drop any in-flight zoom frame/timer on unmount.
  useEffect(
    () => () => {
      if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current);
      if (zoomSettleTimerRef.current !== null) {
        window.clearTimeout(zoomSettleTimerRef.current);
      }
    },
    []
  );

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
      const pdfAspect = baseViewport.width / baseViewport.height;

      // In Full Slide mode, fit stage to the PDF page aspect ratio cleanly.
      // In On Canvas mode, use a 16:9 YouTube widescreen whiteboard stage so portrait PDFs
      // sit centered with wide Grid/Dots/Ruled rough-work space on both sides!
      const stageAspect = isFullSlide ? pdfAspect : 16 / 9;

      let fitStageW = containerSize.width;
      let fitStageH = fitStageW / stageAspect;
      if (fitStageH > containerSize.height) {
        fitStageH = containerSize.height;
        fitStageW = fitStageH * stageAspect;
      }

      fitStageW = Math.max(160, Math.floor(fitStageW));
      fitStageH = Math.max(100, Math.floor(fitStageH));

      // Size the locked PDF inside the stage using docScale while keeping both width & height within stage bounds
      let pdfTargetW = fitStageW * docScale;
      let pdfTargetH = pdfTargetW / pdfAspect;
      const maxPdfH = fitStageH * (isFullSlide ? 1 : Math.min(0.92, docScale + 0.06));
      if (pdfTargetH > maxPdfH) {
        pdfTargetH = maxPdfH;
        pdfTargetW = pdfTargetH * pdfAspect;
      }
      pdfTargetW = Math.max(100, Math.floor(pdfTargetW));

      // Render PDF at a high floor (mobile 1400px / desktop 1800px) so it stays
      // sharp at 100% zoom. When the user has zoomed in, re-raster at the
      // settled zoom level (only once the pinch ends, never during it) so text
      // stays crystal clear at 250% zoom too — the CSS transform alone would
      // just stretch the 100% raster and look blurry.
      const renderZoom = settledZoom >= 1.25 ? settledZoom : 1;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        renderTaskRef.current = null;
      }

      const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
      await renderPdfPageToCanvas(
        pdf,
        safePage,
        bgCanvasRef.current,
        pdfTargetW,
        (task) => {
          renderTaskRef.current = task;
        },
        isMobile ? 1400 : 1800,
        renderZoom
      );

      if (cancelled) return;
      // Silently warm next page in background for instant slide flips
      prefetchPdfPage(pdf, safePage + 1);

      setStageSize({ width: fitStageW, height: fitStageH });

      if (drawCanvasRef.current) {
        const dpr = Math.min((window.devicePixelRatio || 1) * 1.5, 3);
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
  }, [pdf, pageNumber, containerSize, docScale, isFullSlide, settledZoom]);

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
    if (!drawCanvasRef.current) return;

    if ((tool === 'pan' && interactive) || (!interactive && allowPanOnDrag)) {
      e.preventDefault();
      drawCanvasRef.current.setPointerCapture(e.pointerId);
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: viewport.panX,
        panY: viewport.panY,
      };
      return;
    }

    if (!interactive) return;
    e.preventDefault();
    drawCanvasRef.current.setPointerCapture(e.pointerId);

    const pt = getNormalizedPoint(e);

    if (tool === 'laser') {
      isLaserActiveRef.current = true;
      onLaserMove?.(pt);
      return;
    }

    const defaultSize =
      strokeSize ?? (tool === 'highlighter' ? 0.022 : tool === 'eraser' ? 0.028 : 0.0038);

    const newStroke: Stroke = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      tool: tool as 'pen' | 'highlighter' | 'eraser',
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
    if (!drawCanvasRef.current) return;

    if (panStartRef.current && onViewportChange) {
      e.preventDefault();
      const w = Math.max(200, stageSize.width || containerSize.width);
      const h = Math.max(200, stageSize.height || containerSize.height);
      const dx = (e.clientX - panStartRef.current.x) / w;
      const dy = (e.clientY - panStartRef.current.y) / h;
      const nextPanX = panStartRef.current.panX + dx;
      const nextPanY = panStartRef.current.panY + dy;
      onViewportChange((prev) => ({ ...prev, panX: nextPanX, panY: nextPanY }));
      return;
    }

    if (!interactive) return;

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

    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.0012) return;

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
    if (!drawCanvasRef.current) return;

    try {
      drawCanvasRef.current.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    if (panStartRef.current) {
      panStartRef.current = null;
      return;
    }

    if (!interactive) return;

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

  // Coalesce rapid zoom changes to one viewport update per animation frame.
  // A pinch fires a touchmove on nearly every frame, and each one used to
  // trigger a state update + socket emit — that flood is what made zooming
  // jittery and laggy. Now only the latest zoom per frame goes through.
  const scheduleZoom = useCallback(
    (nextZoom: number) => {
      pendingZoomRef.current = Math.max(
        0.5,
        Math.min(2.5, Number(nextZoom.toFixed(2)))
      );
      if (zoomRafRef.current !== null) return;
      zoomRafRef.current = requestAnimationFrame(() => {
        zoomRafRef.current = null;
        const z = pendingZoomRef.current;
        pendingZoomRef.current = null;
        if (z !== null && onViewportChange) {
          onViewportChange((prev) => ({ ...prev, zoom: z }));
        }
      });
    },
    [onViewportChange]
  );

  // Apply any zoom still waiting for its frame (e.g. when the pinch ends).
  const flushPendingZoom = useCallback(() => {
    if (zoomRafRef.current !== null) {
      cancelAnimationFrame(zoomRafRef.current);
      zoomRafRef.current = null;
    }
    const z = pendingZoomRef.current;
    pendingZoomRef.current = null;
    if (z !== null && onViewportChange) {
      onViewportChange((prev) => ({ ...prev, zoom: z }));
    }
  }, [onViewportChange]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!onViewportChange || !e.ctrlKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    const base = pendingZoomRef.current ?? viewport.zoom;
    scheduleZoom(base + delta);
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && onViewportChange) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = { dist: Math.hypot(dx, dy), zoom: viewport.zoom };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchStartRef.current && onViewportChange) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (pinchStartRef.current.dist > 10) {
        const ratio = dist / pinchStartRef.current.dist;
        scheduleZoom(pinchStartRef.current.zoom * ratio);
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      pinchStartRef.current = null;
      // Apply the final pinch zoom straight away so the last frame is not lost.
      flushPendingZoom();
    }
  };

  const patternStyle = isFullSlide ? { backgroundColor: '#ffffff' } : getPatternStyle(canvasSettings);

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
    >
      {pdf ? (
        <div
          className="relative flex items-center justify-center overflow-hidden rounded-xl shadow-xl ring-1 ring-slate-900/10"
          style={{
            width: stageSize.width || 'auto',
            height: stageSize.height || 'auto',
            transform: `translate3d(${viewport.panX * 100}%, ${viewport.panY * 100}%, 0) scale(${viewport.zoom})`,
            transformOrigin: 'center center',
            ...patternStyle,
          }}
        >
          {/* Centered Locked PDF/PPTX Document Layer */}
          <div
            className={`relative ${
              !isFullSlide
                ? 'rounded-md border border-dashed border-slate-400/70 shadow-md'
                : ''
            }`}
          >
            {!isFullSlide && (
              <div className="pointer-events-none absolute -top-5 left-0 inline-flex items-center gap-1 rounded bg-slate-800/85 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                <Lock className="h-2.5 w-2.5 text-amber-400" />
                Locked
              </div>
            )}
            <canvas
              ref={bgCanvasRef}
              className="pointer-events-none block select-none rounded-sm bg-white"
            />
          </div>

          {/* Full-Stage Annotation Layer */}
          <canvas
            ref={drawCanvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            className={`absolute inset-0 block ${
              tool === 'pan' || (!interactive && allowPanOnDrag)
                ? 'touch-draw-surface cursor-grab active:cursor-grabbing'
                : interactive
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
