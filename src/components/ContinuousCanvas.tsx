import React from 'react';
import { Lock, Trash2 } from 'lucide-react';
import type { PDFDocProxy } from '../lib/pdfRenderer';
import type { CanvasSettings, Point, Stroke, StrokeTool } from '../types';
import { SlideCanvas } from './SlideCanvas';

interface ContinuousCanvasProps {
  pdf: PDFDocProxy;
  totalPages: number;
  currentPage: number;
  strokesByPage: Record<string, Stroke[]>;
  remoteActiveStrokes: Record<string, { page: number; stroke: Stroke }>;
  canvasSettings: CanvasSettings;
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
}

export const ContinuousCanvas: React.FC<ContinuousCanvasProps> = ({
  pdf,
  totalPages,
  currentPage,
  strokesByPage,
  remoteActiveStrokes,
  canvasSettings,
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
}) => {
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
      className="h-full w-full overflow-y-auto px-3 py-6 sm:px-8"
      style={bgStyle}
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-8">
        {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pageNum) => {
          const pageStrokes = strokesByPage[String(pageNum)] || [];
          const activeRemote = Object.values(remoteActiveStrokes)
            .filter((entry) => entry.page === pageNum)
            .map((entry) => entry.stroke);
          const pageLaser =
            laserPoint && laserPoint.page === pageNum ? laserPoint.point : null;
          const isCurrent = pageNum === currentPage;

          return (
            <div
              key={pageNum}
              onClick={() => onSelectPage?.(pageNum)}
              className={`group relative rounded-xl transition ${
                isCurrent ? 'ring-2 ring-[#7E03FC]/50' : ''
              }`}
            >
              {/* Slide Header Pill */}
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

              <div className="h-[58vh] min-h-[340px] w-full">
                <SlideCanvas
                  pdf={pdf}
                  pageNumber={pageNum}
                  strokes={pageStrokes}
                  remoteActiveStrokes={activeRemote}
                  canvasSettings={canvasSettings}
                  laserPoint={pageLaser}
                  interactive={interactive}
                  tool={tool}
                  color={color}
                  strokeSize={strokeSize}
                  onStrokeStart={(stroke) => onStrokeStart?.(pageNum, stroke)}
                  onStrokePoints={(strokeId, pts) =>
                    onStrokePoints?.(pageNum, strokeId, pts)
                  }
                  onStrokeEnd={(stroke) => onStrokeEnd?.(pageNum, stroke)}
                  onLaserMove={(pt) => onLaserMove?.(pageNum, pt)}
                  onLaserEnd={onLaserEnd}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
