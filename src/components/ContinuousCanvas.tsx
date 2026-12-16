import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Lock, Trash2 } from 'lucide-react';
import type { PDFDocProxy } from '../lib/pdfRenderer';
import type { CanvasSettings, Point, Stroke, StrokeTool, ViewportState } from '../types';
import { SlideCanvas } from './SlideCanvas';
import {
  continuousCompensatedScroll,
  continuousPanTranslateY,
  wheelZoomFactor,
  zoomAtAnchor,
} from '../lib/viewport';

interface LazySlideItemProps {
  pdf: PDFDocProxy;
  pageNum: number;
  totalPages: number;
  isCurrent: boolean;
  registerRef: (pageNum: number, el: HTMLDivElement | null) => void;
  pageStrokes: Stroke[];
  activeRemote: Stroke[];
  canvasSettings: CanvasSettings;
  viewport: ViewportState;
  pageLaser: Point | null;
  interactive: boolean;
  tool: StrokeTool;
  color: string;
  strokeSize?: number;
  strokeOpacity?: number;
  onSelectPage?: (page: number) => void;
  onDeletePage?: (page: number) => void;
  onStrokeStart?: (page: number, stroke: Stroke) => void;
  onStrokePoints?: (page: number, strokeId: string, points: Point[]) => void;
  onStrokeEnd?: (page: number, stroke: Stroke) => void;
  onStrokeCancel?: (strokeId: string) => void;
  onLaserMove?: (page: number, point: Point) => void;
  onLaserEnd?: () => void;
  onViewportChange?: (next: ViewportState | ((prev: ViewportState) => ViewportState)) => void;
  renderMinWidth?: number;
}

const LazySlideItem: React.FC<LazySlideItemProps> = ({
  pdf,
  pageNum,
  totalPages,
  isCurrent,
  registerRef,
  pageStrokes,
  activeRemote,
  canvasSettings,
  viewport,
  pageLaser,
  interactive,
  tool,
  color,
  strokeSize,
  strokeOpacity,
  onSelectPage,
  onDeletePage,
  onStrokeStart,
  onStrokePoints,
  onStrokeEnd,
  onStrokeCancel,
  onLaserMove,
  onLaserEnd,
  onViewportChange,
  renderMinWidth,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(pageNum === 1);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]) {
          setVisible(entries[0].isIntersecting);
        }
      },
      { rootMargin: isMobile ? '200px 0px' : '300px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={(el) => {
        hostRef.current = el;
        registerRef(pageNum, el);
      }}
      onClick={() => onSelectPage?.(pageNum)}
      className={`group relative snap-start rounded-xl transition ${
        isCurrent ? 'ring-2 ring-[#7E03FC]/50' : ''
      }`}
    >
      <div data-recording-hide className="mb-2 flex items-center justify-between px-1">
        <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-xs">
          <Lock className="h-3 w-3 text-amber-400" />
          Slide {pageNum} of {totalPages}
        </span>

        {onDeletePage && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDeletePage(pageNum);
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-slate-600 opacity-80 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 group-hover:opacity-100"
            title={`Delete Slide ${pageNum}`}
          >
            <Trash2 className="h-3 w-3" />
            Delete
          </button>
        )}
      </div>

      <div className="h-[68vh] min-h-[360px] w-full">
        {visible ? (
          <SlideCanvas
            pdf={pdf}
            pageNumber={pageNum}
            strokes={pageStrokes}
            remoteActiveStrokes={activeRemote}
            canvasSettings={canvasSettings}
            viewport={{ zoom: 1, panX: 0, panY: 0 }}
            laserPoint={pageLaser}
            interactive={interactive}
            tool={tool}
            color={color}
            strokeSize={strokeSize}
            strokeOpacity={strokeOpacity}
            onStrokeStart={(stroke) => {
              onSelectPage?.(pageNum);
              onStrokeStart?.(pageNum, stroke);
            }}
            onStrokePoints={(strokeId, pts) =>
              onStrokePoints?.(pageNum, strokeId, pts)
            }
            onStrokeEnd={(stroke) => onStrokeEnd?.(pageNum, stroke)}
            onStrokeCancel={onStrokeCancel}
            disableZoomGestures
            onLaserMove={(pt) => onLaserMove?.(pageNum, pt)}
            onLaserEnd={onLaserEnd}
            onViewportChange={onViewportChange}
            renderMinWidth={renderMinWidth}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center rounded-xl border border-dashed border-slate-300/60 bg-white/40 text-xs font-medium text-slate-400">
            Slide {pageNum}
          </div>
        )}
      </div>
    </div>
  );
};

interface ContinuousCanvasProps {
  pdf: PDFDocProxy;
  totalPages: number;
  currentPage: number;
  strokesByPage: Record<string, Stroke[]>;
  remoteActiveStrokes: Record<string, { page: number; stroke: Stroke }>;
  canvasSettings: CanvasSettings;
  viewport?: ViewportState;
  laserPoint?: { page: number; point: Point } | null;
  interactive?: boolean;
  tool?: StrokeTool;
  color?: string;
  strokeSize?: number;
  strokeOpacity?: number;
  onSelectPage?: (page: number) => void;
  onDeletePage?: (page: number) => void;
  onStrokeStart?: (page: number, stroke: Stroke) => void;
  onStrokePoints?: (page: number, strokeId: string, points: Point[]) => void;
  onStrokeEnd?: (page: number, stroke: Stroke) => void;
  onStrokeCancel?: (strokeId: string) => void;
  onLaserMove?: (page: number, point: Point) => void;
  onLaserEnd?: () => void;
  onViewportChange?: (next: ViewportState | ((prev: ViewportState) => ViewportState)) => void;
  renderMinWidth?: number;
}

export const ContinuousCanvas: React.FC<ContinuousCanvasProps> = ({
  pdf,
  totalPages,
  currentPage,
  strokesByPage,
  remoteActiveStrokes,
  canvasSettings,
  viewport = { zoom: 1, panX: 0, panY: 0 },
  laserPoint = null,
  interactive = false,
  tool = 'pen',
  color = '#7E03FC',
  strokeSize,
  strokeOpacity,
  onSelectPage,
  onDeletePage,
  onStrokeStart,
  onStrokePoints,
  onStrokeEnd,
  onStrokeCancel,
  onLaserMove,
  onLaserEnd,
  onViewportChange,
  renderMinWidth,
}) => {
  const slideRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const lastScrolledPageRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const prevViewportRef = useRef(viewport);
  const anchorRef = useRef<{ x: number; y: number } | null>(null);
  const pinchRef = useRef<{ dist: number; viewport: ViewportState } | null>(null);
  const pendingViewportRef = useRef<ViewportState | null>(null);
  const zoomRafRef = useRef<number | null>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;

  // The column is scaled from its top centre, so without compensation a
  // zoom while scrolled deep into the deck throws the visible page up or
  // down by zoomChange x distance-from-top. Adjust scroll in the same
  // layout pass so the content under the anchor (pinch midpoint, cursor,
  // or screen centre for buttons/remote) does not move on screen.
  useLayoutEffect(() => {
    const prev = prevViewportRef.current;
    prevViewportRef.current = viewport;
    if (
      prev.zoom === viewport.zoom &&
      prev.panX === viewport.panX &&
      prev.panY === viewport.panY
    ) {
      return;
    }
    const scroller = scrollRef.current;
    const column = columnRef.current;
    if (!scroller || !column) return;
    const columnWidth = column.offsetWidth;
    const columnHeight = column.offsetHeight;
    if (columnWidth === 0 || columnHeight === 0) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const columnRect = column.getBoundingClientRect();
    // Recover the column's untransformed layout offset from its visual rect.
    const prevTy = continuousPanTranslateY(prev, columnHeight, totalPages);
    const columnOffsetTop =
      columnRect.top - scrollerRect.top + scroller.scrollTop - prevTy;
    const columnOffsetLeft =
      columnRect.left -
      scrollerRect.left +
      scroller.scrollLeft -
      prev.panX * columnWidth +
      ((prev.zoom - 1) * columnWidth) / 2;
    const anchor = anchorRef.current ?? {
      x: scroller.clientWidth / 2,
      y: scroller.clientHeight / 2,
    };
    const next = continuousCompensatedScroll({
      scrollLeft: scroller.scrollLeft,
      scrollTop: scroller.scrollTop,
      anchorX: anchor.x,
      anchorY: anchor.y,
      columnOffsetLeft,
      columnOffsetTop,
      columnWidth,
      columnHeight,
      pageCount: totalPages,
      prev,
      next: viewport,
    });
    scroller.scrollLeft = next.scrollLeft;
    scroller.scrollTop = next.scrollTop;
  }, [viewport, totalPages]);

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

  const flushPendingViewport = useCallback(() => {
    if (zoomRafRef.current !== null) {
      cancelAnimationFrame(zoomRafRef.current);
      zoomRafRef.current = null;
    }
    const vp = pendingViewportRef.current;
    pendingViewportRef.current = null;
    if (vp) onViewportChangeRef.current?.(vp);
  }, []);

  useEffect(
    () => () => {
      if (zoomRafRef.current !== null) cancelAnimationFrame(zoomRafRef.current);
    },
    []
  );

  // Ctrl-wheel / trackpad pinch at the scroll-container level (inner
  // SlideCanvas zoom gestures are disabled in continuous mode). Normal
  // wheel scrolling is untouched.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !onViewportChangeRef.current) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      anchorRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const prev = pendingViewportRef.current ?? viewportRef.current;
      // Pan is left unchanged here; scroll compensation anchors the zoom
      // at the cursor. zoomAtAnchor with the current pan as anchor does
      // exactly that.
      scheduleViewport(
        zoomAtAnchor(
          prev,
          prev.zoom * wheelZoomFactor(e.deltaY, e.deltaMode),
          prev.panX,
          prev.panY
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
  }, [scheduleViewport]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 2 || !onViewportChange) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    pinchRef.current = {
      dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      viewport: pendingViewportRef.current ?? viewport,
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 2 || !pinchRef.current || !scrollRef.current) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (pinchRef.current.dist <= 10) return;
    const rect = scrollRef.current.getBoundingClientRect();
    anchorRef.current = {
      x: (a.clientX + b.clientX) / 2 - rect.left,
      y: (a.clientY + b.clientY) / 2 - rect.top,
    };
    const start = pinchRef.current;
    scheduleViewport(
      zoomAtAnchor(
        start.viewport,
        start.viewport.zoom * (dist / start.dist),
        start.viewport.panX,
        start.viewport.panY
      )
    );
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2 && pinchRef.current) {
      pinchRef.current = null;
      flushPendingViewport();
      // Keep the anchor for the final compensation pass, then fall back
      // to centre anchoring for button/remote zooms.
      window.setTimeout(() => {
        anchorRef.current = null;
      }, 80);
    }
  };

  useEffect(() => {
    if (lastScrolledPageRef.current === currentPage) return;
    const isFirstScroll = lastScrolledPageRef.current === null;
    lastScrolledPageRef.current = currentPage;
    const target = slideRefs.current[currentPage];
    if (target) {
      target.scrollIntoView({
        behavior: !isFirstScroll && viewportRef.current.zoom === 1 ? 'smooth' : 'auto',
        block: 'center',
      });
    }
  }, [currentPage]);

  const registerRef = (pageNum: number, el: HTMLDivElement | null) => {
    slideRefs.current[pageNum] = el;
  };

  const s = Math.max(16, Math.min(64, canvasSettings.spacing || 32));
  const isDark =
    canvasSettings.pattern === 'blackboard' ||
    canvasSettings.boardColor === '#162822' ||
    canvasSettings.boardColor === '#0F172A';
  const bg =
    canvasSettings.boardColor && canvasSettings.boardColor !== 'auto'
      ? canvasSettings.boardColor
      : canvasSettings.pattern === 'blackboard'
        ? '#162822'
        : '#ffffff';
  const lineColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(148,163,184,0.28)';

  const bgStyle: React.CSSProperties =
    canvasSettings.pattern === 'grid'
      ? {
          backgroundColor: bg,
          backgroundImage: `linear-gradient(to right, ${lineColor} 1px, transparent 1px), linear-gradient(to bottom, ${lineColor} 1px, transparent 1px)`,
          backgroundSize: `${s}px ${s}px`,
        }
      : canvasSettings.pattern === 'dots'
        ? {
            backgroundColor: bg,
            backgroundImage: `radial-gradient(${
              isDark ? 'rgba(255,255,255,0.22)' : 'rgba(100,116,139,0.35)'
            } 1.3px, transparent 1.3px)`,
            backgroundSize: `${s}px ${s}px`,
          }
        : canvasSettings.pattern === 'ruled'
          ? {
              backgroundColor: bg,
              backgroundImage: `linear-gradient(to bottom, transparent ${s - 1}px, ${lineColor} ${s}px)`,
              backgroundSize: `100% ${s}px`,
            }
          : { backgroundColor: bg };

  return (
    <div
      ref={scrollRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      className={`h-full w-full overflow-auto px-3 py-6 sm:px-8 ${
        viewport.zoom === 1 && viewport.panX === 0 && viewport.panY === 0
          ? 'snap-y snap-mandatory'
          : 'snap-none'
      }`}
      style={{ ...bgStyle, overflowAnchor: 'none', overscrollBehavior: 'contain' }}
    >
      <div
        ref={columnRef}
        className="mx-auto flex w-full max-w-6xl flex-col gap-8"
        style={{
          // Pan Y is a fraction of one slide, not of the whole column:
          // translate % of column height used to fling the deck screens away.
          transform: `translate3d(${viewport.panX * 100}%, ${
            (viewport.panY * 100) / Math.max(1, totalPages)
          }%, 0) scale(${viewport.zoom})`,
          transformOrigin: 'top center',
          willChange: 'transform',
        }}
      >
        {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pageNum) => {
          const pageStrokes = strokesByPage[String(pageNum)] || [];
          const activeRemote = Object.values(remoteActiveStrokes)
            .filter((entry) => entry.page === pageNum)
            .map((entry) => entry.stroke);
          const pageLaser =
            laserPoint && laserPoint.page === pageNum ? laserPoint.point : null;

          return (
            <LazySlideItem
              key={pageNum}
              pdf={pdf}
              pageNum={pageNum}
              totalPages={totalPages}
              isCurrent={pageNum === currentPage}
              registerRef={registerRef}
              pageStrokes={pageStrokes}
              activeRemote={activeRemote}
              canvasSettings={canvasSettings}
              viewport={viewport}
              pageLaser={pageLaser}
              interactive={interactive}
              tool={tool}
              color={color}
              strokeSize={strokeSize}
              strokeOpacity={strokeOpacity}
              onSelectPage={onSelectPage}
              onDeletePage={onDeletePage}
              onStrokeStart={onStrokeStart}
              onStrokePoints={onStrokePoints}
              onStrokeEnd={onStrokeEnd}
              onStrokeCancel={onStrokeCancel}
              onLaserMove={onLaserMove}
              onLaserEnd={onLaserEnd}
              onViewportChange={onViewportChange}
              renderMinWidth={pageNum === currentPage ? renderMinWidth : undefined}
            />
          );
        })}
      </div>
    </div>
  );
};
