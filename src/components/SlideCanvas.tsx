import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Lock } from 'lucide-react';
import type { PDFDocProxy } from '../lib/pdfRenderer';
import {
  drawStroke,
  prefetchPdfPage,
  renderPdfPageToCanvas,
  renderStrokesToCanvas,
} from '../lib/pdfRenderer';
import type { CanvasSettings, Point, Stroke, StrokeTool, ViewportState } from '../types';
import { pinchViewport, wheelZoomFactor, zoomAtAnchor } from '../lib/viewport';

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
  strokeOpacity?: number;
  onStrokeStart?: (stroke: Stroke) => void;
  onStrokePoints?: (strokeId: string, points: Point[]) => void;
  onStrokeEnd?: (stroke: Stroke) => void;
  onStrokeCancel?: (strokeId: string) => void;
  /** Continuous mode owns pinch/wheel at the scroll container level. */
  disableZoomGestures?: boolean;
  onLaserMove?: (point: Point) => void;
  onLaserEnd?: () => void;
  onViewportChange?: (next: ViewportState | ((prev: ViewportState) => ViewportState)) => void;
  /** Minimum PDF raster width; matches selected recording quality. */
  renderMinWidth?: number;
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
  strokeOpacity = 1,
  onStrokeStart,
  onStrokePoints,
  onStrokeEnd,
  onStrokeCancel,
  disableZoomGestures = false,
  onLaserMove,
  onLaserEnd,
  onViewportChange,
  renderMinWidth,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);

  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [eraserPoint, setEraserPoint] = useState<Point | null>(null);
  // Tool cursor preview (Shiv, 23 Dec): small point matching the tool
  // — pen dot, highlighter marker, eraser ring, laser glow — never a
  // + crosshair or big arrow over the slide.
  const [hoverPoint, setHoverPoint] = useState<Point | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const activeStrokeRef = useRef<Stroke | null>(null);
  const isLaserActiveRef = useRef(false);
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(
    null
  );
  const pinchStartRef = useRef<{
    dist: number;
    viewport: ViewportState;
    midX: number;
    midY: number;
  } | null>(null);
  const pendingPointsRef = useRef<Point[]>([]);
  const batchTimerRef = useRef<number | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);

  // Zoom the user has settled on (300ms after the pinch/wheel stops). The PDF
  // re-rasters at this zoom so it stays crystal clear when zoomed in.
  const [settledZoom, setSettledZoom] = useState(1);
  const zoomSettleTimerRef = useRef<number | null>(null);
  // Coalesced pinch/wheel zoom: only the latest zoom per animation frame
  // reaches the viewport, instead of one update per touchmove.
  const pendingViewportRef = useRef<ViewportState | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;

  const docScale = Math.max(0.55, Math.min(1, canvasSettings.docScale ?? 0.85));
  const isFullSlide = docScale >= 0.99;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      setContainerSize((prev) =>
        Math.abs(prev.width - rect.width) < 0.5 &&
        Math.abs(prev.height - rect.height) < 0.5
          ? prev
          : { width: rect.width, height: rect.height }
      );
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
      setSettledZoom(Math.round(viewport.zoom * 4) / 4);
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

      // Display floor only; recording resolution (renderMinWidth) is passed
      // solely while recording the current slide, so normal teaching never
      // pays for 2K/4K rasters on every visible slide.
      const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
      await renderPdfPageToCanvas(
        pdf,
        safePage,
        bgCanvasRef.current,
        pdfTargetW,
        (task) => {
          renderTaskRef.current = task;
        },
        Math.max(isMobile ? 1200 : 1400, renderMinWidth ?? 0),
        renderZoom
      );

      if (cancelled) return;
      // Silently warm next page in background for instant slide flips
      prefetchPdfPage(pdf, safePage + 1);

      setStageSize((prev) =>
        prev.width === fitStageW && prev.height === fitStageH
          ? prev
          : { width: fitStageW, height: fitStageH }
      );

      if (drawCanvasRef.current) {
        // Annotation layer at display size (capped); only the recording
        // slide grows to recording width, and only while recording.
        const dpr = Math.min((window.devicePixelRatio || 1) * 1.25, 2);
        const displayW = Math.min(2048, Math.round(fitStageW * dpr));
        const targetW = Math.max(displayW, Math.min(renderMinWidth ?? 0, 3840));
        const targetH = Math.round(targetW * (fitStageH / Math.max(1, fitStageW)));
        // Resizing a canvas clears it; only do it when the size truly
        // changed so settled-zoom re-rasters don't blank the strokes.
        if (
          drawCanvasRef.current.width !== targetW ||
          drawCanvasRef.current.height !== targetH
        ) {
          drawCanvasRef.current.width = targetW;
          drawCanvasRef.current.height = targetH;
          renderStrokesToCanvas(drawCanvasRef.current, strokes, remoteActiveStrokes);
        }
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
  }, [pdf, pageNumber, containerSize, docScale, isFullSlide, settledZoom, renderMinWidth]);

  const redrawRafRef = useRef<number | null>(null);
  const latestStrokesRef = useRef({ strokes, remoteActiveStrokes });
  latestStrokesRef.current = { strokes, remoteActiveStrokes };
  useEffect(() => {
    if (!drawCanvasRef.current || stageSize.width === 0) return;
    // Remote stroke batches arrive every ~20ms; coalesce full redraws to
    // one per animation frame so a busy board cannot saturate the tab.
    if (redrawRafRef.current !== null) return;
    redrawRafRef.current = requestAnimationFrame(() => {
      redrawRafRef.current = null;
      if (!drawCanvasRef.current) return;
      const latest = latestStrokesRef.current;
      const activeList = activeStrokeRef.current
        ? [...latest.remoteActiveStrokes, activeStrokeRef.current]
        : latest.remoteActiveStrokes;
      renderStrokesToCanvas(drawCanvasRef.current, latest.strokes, activeList);
    });
  }, [strokes, remoteActiveStrokes, stageSize]);
  useEffect(
    () => () => {
      if (redrawRafRef.current !== null) cancelAnimationFrame(redrawRafRef.current);
    },
    []
  );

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

  // Coalesce rapid viewport changes to one update per animation frame.
  // A pinch fires a touchmove on nearly every frame; only the latest
  // viewport per frame reaches state + socket, so the gesture stays smooth.
  const scheduleViewport = useCallback((next: ViewportState) => {
    pendingViewportRef.current = next;
    if (zoomRafRef.current !== null) return;
    zoomRafRef.current = requestAnimationFrame(() => {
      zoomRafRef.current = null;
      const vp = pendingViewportRef.current;
      pendingViewportRef.current = null;
      if (vp) onViewportChangeRef.current?.(vp);
    });
  }, []);

  // Apply any viewport still waiting for its frame (e.g. when a pinch ends).
  const flushPendingViewport = useCallback(() => {
    if (zoomRafRef.current !== null) {
      cancelAnimationFrame(zoomRafRef.current);
      zoomRafRef.current = null;
    }
    const vp = pendingViewportRef.current;
    pendingViewportRef.current = null;
    if (vp) onViewportChangeRef.current?.(vp);
  }, []);

  const cancelActiveStroke = useCallback(() => {
    if (batchTimerRef.current !== null) {
      window.clearTimeout(batchTimerRef.current);
      batchTimerRef.current = null;
    }
    pendingPointsRef.current = [];
    if (activeStrokeRef.current) {
      const cancelledId = activeStrokeRef.current.id;
      activeStrokeRef.current = null;
      onStrokeCancel?.(cancelledId);
      if (drawCanvasRef.current) {
        renderStrokesToCanvas(drawCanvasRef.current, strokes, remoteActiveStrokes);
      }
    }
    if (isLaserActiveRef.current) {
      isLaserActiveRef.current = false;
      onLaserEnd?.();
    }
  }, [onStrokeCancel, onLaserEnd, strokes, remoteActiveStrokes]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawCanvasRef.current) return;

    // A second finger means pinch-zoom, not drawing: cancel whatever the
    // first finger started so zooming never leaves a stray stroke behind.
    if (e.pointerType === 'touch' && !e.isPrimary) {
      panStartRef.current = null;
      cancelActiveStroke();
      return;
    }
    if (pinchStartRef.current) return;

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
    if (tool === 'eraser') setEraserPoint(pt);
    if (e.pointerType !== 'touch') setHoverPoint(pt);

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
      ...(tool === 'eraser' ? {} : { opacity: strokeOpacity }),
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
    if (e.pointerType !== 'touch' && interactive && tool !== 'pan') {
      setHoverPoint(getNormalizedPoint(e));
    }

    if (panStartRef.current && onViewportChange) {
      e.preventDefault();
      const w = Math.max(200, stageSize.width || containerSize.width);
      const h = Math.max(200, stageSize.height || containerSize.height);
      const dx = (e.clientX - panStartRef.current.x) / w;
      const dy = (e.clientY - panStartRef.current.y) / h;
      const nextPanX = panStartRef.current.panX + dx;
      const nextPanY = panStartRef.current.panY + dy;
      scheduleViewport({
        zoom: (pendingViewportRef.current ?? viewport).zoom,
        panX: nextPanX,
        panY: nextPanY,
      });
      return;
    }

    if (!interactive) return;

    if (isLaserActiveRef.current && tool === 'laser') {
      e.preventDefault();
      onLaserMove?.(getNormalizedPoint(e));
      return;
    }

    if (!activeStrokeRef.current) {
      if (tool === 'eraser' && interactive) {
        setEraserPoint(getNormalizedPoint(e));
      }
      return;
    }
    e.preventDefault();

    const pt = getNormalizedPoint(e);
    if (tool === 'eraser') setEraserPoint(pt);
    const pts = activeStrokeRef.current.points;
    const prev = pts[pts.length - 1];

    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.0012) return;

    pts.push(pt);
    pendingPointsRef.current.push(pt);
    const active = activeStrokeRef.current;
    if (active.tool === 'pen' && (active.opacity ?? 1) >= 1 && prev) {
      // Incremental: paint only the new segment. Redrawing every stroke on
      // a large canvas per pointermove is what made writing lag/stick.
      const ctx = drawCanvasRef.current.getContext('2d');
      if (ctx) {
        drawStroke(
          ctx,
          { ...active, points: [prev, pt] },
          drawCanvasRef.current.width,
          drawCanvasRef.current.height
        );
      }
    } else {
      // Eraser/highlighter/translucent pen need a full redraw to composite
      // correctly (alpha joints would double-darken if painted piecemeal).
      renderStrokesToCanvas(drawCanvasRef.current, strokes, [
        ...remoteActiveStrokes,
        active,
      ]);
    }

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
      flushPendingViewport();
      return;
    }

    if (!interactive) return;

    if (isLaserActiveRef.current) {
      isLaserActiveRef.current = false;
      onLaserEnd?.();
      return;
    }

    setEraserPoint(null);
    if (!activeStrokeRef.current) return;
    e.preventDefault();

    const finalPt = getNormalizedPoint(e);
    const pts = activeStrokeRef.current.points;
    const prevPt = pts[pts.length - 1];
    if (!prevPt || Math.hypot(finalPt.x - prevPt.x, finalPt.y - prevPt.y) >= 0.0012) {
      pts.push(finalPt);
      pendingPointsRef.current.push(finalPt);
    }
    flushPoints();
    const completed = activeStrokeRef.current;
    activeStrokeRef.current = null;
    onStrokeEnd?.(completed);
  };

  const cancelPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try { drawCanvasRef.current?.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    panStartRef.current = null;
    setEraserPoint(null);
    cancelActiveStroke();
  };

  // Anchor offset of a client point from the stage centre, in stage-size
  // fractions. The stage rect already includes pan+zoom, so recover the
  // untransformed centre before measuring.
  const anchorOffset = useCallback(
    (clientX: number, clientY: number) => {
      const stage = stageRef.current;
      const vp = pendingViewportRef.current ?? viewportRef.current;
      if (!stage || stageSize.width === 0 || stageSize.height === 0) {
        return { x: 0, y: 0 };
      }
      const rect = stage.getBoundingClientRect();
      const centreX = rect.left + rect.width / 2 - vp.panX * stageSize.width;
      const centreY = rect.top + rect.height / 2 - vp.panY * stageSize.height;
      return {
        x: (clientX - centreX) / stageSize.width,
        y: (clientY - centreY) / stageSize.height,
      };
    },
    [stageSize]
  );

  // Ctrl-wheel / trackpad pinch, anchored at the cursor. A native
  // non-passive listener is required: React wheel handlers cannot reliably
  // preventDefault the browser's own page zoom.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || disableZoomGestures) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !onViewportChangeRef.current) return;
      e.preventDefault();
      const prev = pendingViewportRef.current ?? viewportRef.current;
      const anchor = anchorOffset(e.clientX, e.clientY);
      scheduleViewport(
        zoomAtAnchor(
          prev,
          prev.zoom * wheelZoomFactor(e.deltaY, e.deltaMode),
          anchor.x,
          anchor.y
        )
      );
    };
    const onTouchMoveNative = (e: TouchEvent) => {
      if (e.touches.length === 2) e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchmove', onTouchMoveNative, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', onTouchMoveNative);
    };
  }, [disableZoomGestures, anchorOffset, scheduleViewport]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (disableZoomGestures || e.touches.length !== 2 || !onViewportChange) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    const mid = anchorOffset((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    pinchStartRef.current = {
      dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      viewport: pendingViewportRef.current ?? viewport,
      midX: mid.x,
      midY: mid.y,
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (disableZoomGestures || e.touches.length !== 2 || !pinchStartRef.current) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (pinchStartRef.current.dist <= 10) return;
    const mid = anchorOffset((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    const start = pinchStartRef.current;
    scheduleViewport(
      pinchViewport(
        start.viewport,
        start.midX,
        start.midY,
        mid.x,
        mid.y,
        dist / start.dist
      )
    );
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2 && pinchStartRef.current) {
      pinchStartRef.current = null;
      // Apply the final pinch viewport straight away so the last frame of
      // the gesture is not lost.
      flushPendingViewport();
    }
  };

  const patternStyle = isFullSlide ? { backgroundColor: '#ffffff' } : getPatternStyle(canvasSettings);

  return (
    <div
      ref={containerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
      style={disableZoomGestures ? undefined : { touchAction: 'none' }}
    >
      {pdf ? (
        <div
          ref={stageRef}
          className="relative flex items-center justify-center overflow-hidden rounded-xl shadow-xl ring-1 ring-slate-900/10"
          style={{
            width: stageSize.width || 'auto',
            height: stageSize.height || 'auto',
            transform: `translate3d(${viewport.panX * 100}%, ${viewport.panY * 100}%, 0) scale(${viewport.zoom})`,
            transformOrigin: 'center center',
            willChange: 'transform',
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
            onPointerCancel={cancelPointer}
            onPointerLeave={() => { setHoverPoint(null); setEraserPoint(null); }}
            className={`absolute inset-0 block ${
              tool === 'pan' || (!interactive && allowPanOnDrag)
                ? 'touch-draw-surface cursor-grab active:cursor-grabbing'
                : interactive
                  ? 'touch-draw-surface cursor-none'
                  : 'pointer-events-none'
            }`}
          />

          {/* Tool cursor preview: pen = small dot in pen colour/size,
              highlighter = larger translucent marker point, laser =
              glowing dot. Eraser ring below. Move/pan keeps grab hand. */}
          {interactive && hoverPoint && stageSize.width > 0 && (tool === 'pen' || tool === 'highlighter' || tool === 'laser') && (
            <div
              data-tool-cursor={tool}
              className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{
                left: `${hoverPoint.x * 100}%`,
                top: `${hoverPoint.y * 100}%`,
                width: tool === 'laser' ? 14 : Math.max(tool === 'highlighter' ? 16 : 5, (strokeSize ?? (tool === 'highlighter' ? 0.022 : 0.0038)) * stageSize.width),
                height: tool === 'laser' ? 14 : Math.max(tool === 'highlighter' ? 16 : 5, (strokeSize ?? (tool === 'highlighter' ? 0.022 : 0.0038)) * stageSize.width),
                backgroundColor: tool === 'laser' ? '#ef4444' : color,
                opacity: tool === 'highlighter' ? 0.35 : tool === 'pen' ? Math.max(0.35, strokeOpacity) : 1,
                border: tool === 'laser' ? '2px solid #fff' : '1.5px solid rgba(255,255,255,0.9)',
                boxShadow: tool === 'laser'
                  ? '0 0 14px rgba(239,68,68,0.95), 0 0 4px rgba(239,68,68,0.9)'
                  : '0 0 0 1px rgba(15,23,42,0.35)',
              }}
            />
          )}

          {/* Eraser size ring: shows exactly what will be erased */}
          {tool === 'eraser' && (eraserPoint || hoverPoint) && stageSize.width > 0 && (
            <div
              className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-slate-700/70 bg-white/25"
              style={{
                left: `${(eraserPoint || hoverPoint)!.x * 100}%`,
                top: `${(eraserPoint || hoverPoint)!.y * 100}%`,
                width: Math.max(10, (strokeSize ?? 0.032) * stageSize.width),
                height: Math.max(10, (strokeSize ?? 0.032) * stageSize.width),
              }}
            />
          )}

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
