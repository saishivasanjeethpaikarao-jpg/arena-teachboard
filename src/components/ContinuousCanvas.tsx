import React, { useEffect, useRef, useState } from 'react';
import { Lock, Trash2 } from 'lucide-react';
import type { PDFDocProxy } from '../lib/pdfRenderer';
import type { CanvasSettings, Point, Stroke, StrokeTool, ViewportState } from '../types';
import { SlideCanvas } from './SlideCanvas';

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
  onSelectPage?: (page: number) => void;
  onDeletePage?: (page: number) => void;
  onStrokeStart?: (page: number, stroke: Stroke) => void;
  onStrokePoints?: (page: number, strokeId: string, points: Point[]) => void;
  onStrokeEnd?: (page: number, stroke: Stroke) => void;
  onLaserMove?: (page: number, point: Point) => void;
  onLaserEnd?: () => void;
  onViewportChange?: (next: ViewportState | ((prev: ViewportState) => ViewportState)) => void;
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
  onSelectPage,
  onDeletePage,
  onStrokeStart,
  onStrokePoints,
  onStrokeEnd,
  onLaserMove,
  onLaserEnd,
  onViewportChange,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(pageNum <= 2);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]) {
          setVisible(entries[0].isIntersecting);
        }
      },
      { rootMargin: '700px 0px' }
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
      className={`group relative rounded-xl transition ${
        isCurrent ? 'ring-2 ring-[#7E03FC]/50' : ''
      }`}
    >
      <div className="mb-2 flex items-center justify-between px-1">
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

      <div
        className="w-full"
        style={{
          height: `${Math.round(58 * Math.max(0.5, Math.min(2.5, viewport.zoom)))}vh`,
          minHeight: `${Math.round(300 * Math.max(0.5, Math.min(2.5, viewport.zoom)))}px`,
        }}
      >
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
            onStrokeStart={(stroke) => {
              onSelectPage?.(pageNum);
              onStrokeStart?.(pageNum, stroke);
            }}
            onStrokePoints={(strokeId, pts) =>
              onStrokePoints?.(pageNum, strokeId, pts)
            }
            onStrokeEnd={(stroke) => onStrokeEnd?.(pageNum, stroke)}
            onLaserMove={(pt) => onLaserMove?.(pageNum, pt)}
            onLaserEnd={onLaserEnd}
            onViewportChange={onViewportChange}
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
  onSelectPage?: (page: number) => void;
  onDeletePage?: (page: number) => void;
  onStrokeStart?: (page: number, stroke: Stroke) => void;
  onStrokePoints?: (page: number, strokeId: string, points: Point[]) => void;
  onStrokeEnd?: (page: number, stroke: Stroke) => void;
  onLaserMove?: (page: number, point: Point) => void;
  onLaserEnd?: () => void;
  onViewportChange?: (next: ViewportState | ((prev: ViewportState) => ViewportState)) => void;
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
  onSelectPage,
  onDeletePage,
  onStrokeStart,
  onStrokePoints,
  onStrokeEnd,
  onLaserMove,
  onLaserEnd,
  onViewportChange,
}) => {
  const slideRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const lastScrolledPageRef = useRef<number>(currentPage);

  useEffect(() => {
    if (lastScrolledPageRef.current === currentPage) return;
    lastScrolledPageRef.current = currentPage;
    const target = slideRefs.current[currentPage];
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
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
      className="h-full w-full overflow-auto px-3 py-6 sm:px-8"
      style={bgStyle}
    >
      <div
        className="mx-auto flex flex-col gap-8 transition-all duration-150"
        style={{
          width: viewport.zoom > 1 ? `${Math.round(viewport.zoom * 100)}%` : '100%',
          maxWidth: viewport.zoom > 1 ? 'none' : `${Math.round(1024 * viewport.zoom)}px`,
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
              onSelectPage={onSelectPage}
              onDeletePage={onDeletePage}
              onStrokeStart={onStrokeStart}
              onStrokePoints={onStrokePoints}
              onStrokeEnd={onStrokeEnd}
              onLaserMove={onLaserMove}
              onLaserEnd={onLaserEnd}
              onViewportChange={onViewportChange}
            />
          );
        })}
      </div>
    </div>
  );
};
