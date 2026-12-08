import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Eraser,
  FilePlus2,
  Hand,
  Highlighter,
  Pen,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { ContinuousCanvas } from '../components/ContinuousCanvas';
import { SlideCanvas } from '../components/SlideCanvas';
import { trackEvent } from '../lib/analytics';
import { loadPdfDocument, type PDFDocProxy } from '../lib/pdfRenderer';
import { useRoomSocket } from '../lib/useRoomSocket';
import type { StrokeTool } from '../types';

interface PhoneRoomProps {
  code: string;
  onNavigate: (path: string) => void;
}

const PALETTE = [
  { name: 'Arena Purple', value: '#7E03FC' },
  { name: 'Red', value: '#EF4444' },
  { name: 'Blue', value: '#2563EB' },
  { name: 'Green', value: '#16A34A' },
  { name: 'Amber', value: '#F59E0B' },
  { name: 'Black', value: '#111827' },
];

const THICKNESS_OPTIONS = [
  { label: 'Fine', pen: 0.0028, highlighter: 0.018, eraser: 0.022, dot: 6 },
  { label: 'Medium', pen: 0.0048, highlighter: 0.026, eraser: 0.032, dot: 10 },
  { label: 'Bold', pen: 0.0085, highlighter: 0.04, eraser: 0.048, dot: 15 },
];

export const PhoneRoom: React.FC<PhoneRoomProps> = ({ code, onNavigate }) => {
  const {
    connected,
    error,
    roomState,
    remoteActiveStrokes,
    laserPoint,
    viewport,
    changePage,
    emitStrokeStart,
    emitStrokePoints,
    emitStrokeEnd,
    emitLaserMove,
    emitLaserEnd,
    undoStroke,
    clearPage,
    updateViewport,
  } = useRoomSocket(code, 'phone');

  const [pdf, setPdf] = useState<PDFDocProxy | null>(null);
  const [tool, setTool] = useState<StrokeTool>('pen');
  const [color, setColor] = useState<string>('#7E03FC');
  const [thicknessIdx, setThicknessIdx] = useState<number>(1);
  const [showColors, setShowColors] = useState(false);
  const [addingBlank, setAddingBlank] = useState(false);

  const loadedFileVersionRef = useRef<number>(0);

  useEffect(() => {
    trackEvent('phone_joined');
  }, [code]);

  useEffect(() => {
    if (!roomState?.hasFile) return;
    if (loadedFileVersionRef.current === roomState.fileVersion && pdf) return;

    let cancelled = false;
    const fileUrl = `/api/rooms/${code}/file?v=${roomState.fileVersion}`;
    loadPdfDocument(fileUrl)
      .then((loadedPdf) => {
        if (cancelled) return;
        loadedFileVersionRef.current = roomState.fileVersion;
        setPdf(loadedPdf);
      })
      .catch(console.error);

    return () => {
      cancelled = true;
    };
  }, [code, roomState?.hasFile, roomState?.fileVersion, pdf]);

  const handleAddBlankSlide = async () => {
    if (addingBlank) return;
    setAddingBlank(true);
    try {
      await fetch(`/api/rooms/${code}/blank-page`, { method: 'POST' });
    } finally {
      setAddingBlank(false);
    }
  };

  const currentPage = roomState?.currentPage || 1;
  const totalPages = pdf?.numPages || roomState?.totalPages || 0;
  const pageStrokes = roomState?.strokesByPage[String(currentPage)] || [];

  const activeRemoteList = Object.values(remoteActiveStrokes)
    .filter((entry) => entry.page === currentPage)
    .map((entry) => entry.stroke);
  const activeLaser =
    laserPoint && laserPoint.page === currentPage ? laserPoint.point : null;

  const thickness = THICKNESS_OPTIONS[thicknessIdx];
  const currentStrokeSize =
    tool === 'highlighter'
      ? thickness.highlighter
      : tool === 'eraser'
        ? thickness.eraser
        : thickness.pen;

  if (error) {
    return (
      <div className="flex h-[100dvh] flex-col items-center justify-center bg-slate-950 p-6 text-center text-white">
        <AlertCircle className="h-10 w-10 text-red-400" />
        <h2 className="font-display mt-3 text-lg font-bold">Room Not Found</h2>
        <p className="mt-1 text-sm text-slate-400">{error}</p>
        <button
          onClick={() => onNavigate('/')}
          className="mt-5 rounded-xl bg-[#7E03FC] px-5 py-3 text-sm font-semibold text-white"
        >
          Enter Another Code
        </button>
      </div>
    );
  }

  return (
    <div className="touch-draw-surface flex h-[100dvh] flex-col overflow-hidden bg-slate-950 text-white">
      {/* Compact Top Bar */}
      <header className="flex shrink-0 items-center justify-between border-b border-white/10 bg-slate-900/90 px-3 py-2 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              connected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
            }`}
          />
          <span className="font-mono-code text-xs font-bold tracking-wider text-white">
            {code}
          </span>
        </div>

        {totalPages > 0 && (
          <div className="flex items-center gap-1 rounded-full bg-white/10 p-1">
            <button
              onClick={() => currentPage > 1 && changePage(currentPage - 1)}
              disabled={currentPage <= 1}
              className="flex h-8 w-8 items-center justify-center rounded-full text-white active:bg-white/20 disabled:opacity-30"
              aria-label="Previous slide"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="font-mono-code min-w-[50px] text-center text-xs font-semibold">
              {currentPage}/{totalPages}
            </span>
            <button
              onClick={() => currentPage < totalPages && changePage(currentPage + 1)}
              disabled={currentPage >= totalPages}
              className="flex h-8 w-8 items-center justify-center rounded-full text-white active:bg-white/20 disabled:opacity-30"
              aria-label="Next slide"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-1">
          <button
            onClick={() =>
              updateViewport((prev) => ({
                ...prev,
                zoom: Math.max(0.5, Number((prev.zoom - 0.2).toFixed(2))),
              }))
            }
            className="flex h-9 w-8 items-center justify-center rounded-lg text-slate-300 active:bg-white/10"
            title="Zoom out (synced)"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            onClick={() =>
              updateViewport((prev) => ({
                ...prev,
                zoom: Math.min(2.5, Number((prev.zoom + 0.2).toFixed(2))),
              }))
            }
            className="flex h-9 w-8 items-center justify-center rounded-lg text-slate-300 active:bg-white/10"
            title="Zoom in (synced)"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            onClick={handleAddBlankSlide}
            disabled={addingBlank}
            className="flex h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-300 active:bg-white/10 disabled:opacity-40"
            title="Add blank whiteboard slide"
          >
            <FilePlus2 className="h-4 w-4" />
          </button>
          <button
            onClick={() => clearPage(currentPage)}
            disabled={pageStrokes.length === 0}
            className="flex h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-300 active:bg-white/10 disabled:opacity-30"
            title="Clear drawings on this slide"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Full-Screen Slide Drawing Area */}
      <main className="relative flex flex-1 items-center justify-center overflow-hidden p-2">
        {!roomState?.hasFile ? (
          <div className="flex flex-col items-center px-6 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-[#7E03FC]" />
            <p className="font-display mt-3 text-base font-semibold">
              Connected to Room {code}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Upload a PDF/PPTX on your laptop, or tap below to start a blank board.
            </p>
            <button
              onClick={handleAddBlankSlide}
              disabled={addingBlank}
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#7E03FC] px-4 py-2.5 text-xs font-semibold text-white"
            >
              <FilePlus2 className="h-4 w-4" />
              Start Blank Whiteboard
            </button>
          </div>
        ) : roomState?.canvasSettings?.layoutMode === 'continuous' && pdf ? (
          <ContinuousCanvas
            pdf={pdf}
            totalPages={totalPages}
            currentPage={currentPage}
            strokesByPage={roomState.strokesByPage}
            remoteActiveStrokes={remoteActiveStrokes}
            canvasSettings={roomState.canvasSettings}
            viewport={viewport}
            laserPoint={laserPoint}
            interactive={true}
            tool={tool}
            color={color}
            strokeSize={currentStrokeSize}
            onStrokeStart={(pageNum, stroke) => {
              setShowColors(false);
              emitStrokeStart(pageNum, stroke);
            }}
            onStrokePoints={(pageNum, strokeId, points) =>
              emitStrokePoints(pageNum, strokeId, points)
            }
            onStrokeEnd={(pageNum, stroke) => emitStrokeEnd(pageNum, stroke)}
            onLaserMove={(pageNum, point) => emitLaserMove(pageNum, point)}
            onLaserEnd={emitLaserEnd}
            onViewportChange={updateViewport}
          />
        ) : (
          <SlideCanvas
            pdf={pdf}
            pageNumber={currentPage}
            strokes={pageStrokes}
            remoteActiveStrokes={activeRemoteList}
            canvasSettings={roomState?.canvasSettings}
            viewport={viewport}
            laserPoint={activeLaser}
            interactive={true}
            tool={tool}
            color={color}
            strokeSize={currentStrokeSize}
            onStrokeStart={(stroke) => {
              setShowColors(false);
              emitStrokeStart(currentPage, stroke);
            }}
            onStrokePoints={(strokeId, points) =>
              emitStrokePoints(currentPage, strokeId, points)
            }
            onStrokeEnd={(stroke) => emitStrokeEnd(currentPage, stroke)}
            onLaserMove={(point) => emitLaserMove(currentPage, point)}
            onLaserEnd={emitLaserEnd}
            onViewportChange={updateViewport}
          />
        )}

        {/* Color & Thickness Popover */}
        <AnimatePresence>
          {showColors && (
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              transition={{ duration: 0.15 }}
              className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 flex-col gap-3 rounded-2xl border border-white/15 bg-slate-900/95 px-4 py-3.5 shadow-2xl backdrop-blur-md"
            >
              <div className="flex items-center justify-center gap-2.5">
                {PALETTE.map((swatch) => (
                  <button
                    key={swatch.value}
                    onClick={() => {
                      setColor(swatch.value);
                      if (tool === 'eraser' || tool === 'laser') setTool('pen');
                      setShowColors(false);
                    }}
                    aria-label={swatch.name}
                    className={`h-9 w-9 rounded-full border-2 transition active:scale-90 ${
                      color === swatch.value
                        ? 'scale-110 border-white ring-2 ring-[#7E03FC]'
                        : 'border-white/25'
                    }`}
                    style={{ backgroundColor: swatch.value }}
                  />
                ))}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                <span className="text-[11px] font-semibold text-slate-400">Size</span>
                <div className="flex items-center gap-2">
                  {THICKNESS_OPTIONS.map((opt, idx) => (
                    <button
                      key={opt.label}
                      onClick={() => {
                        setThicknessIdx(idx);
                        setShowColors(false);
                      }}
                      className={`flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
                        thicknessIdx === idx
                          ? 'bg-[#7E03FC] text-white'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      <span
                        className="rounded-full bg-current"
                        style={{ width: opt.dot, height: opt.dot }}
                      />
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Mobile-First Bottom Drawing Toolbar (big touch targets) */}
      <footer className="shrink-0 border-t border-white/10 bg-slate-900/95 px-2 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur-md">
        <div className="mx-auto flex max-w-md items-center justify-around gap-1">
          <button
            onClick={() => {
              setTool('pen');
              setShowColors(false);
            }}
            className={`flex h-12 min-w-[48px] flex-col items-center justify-center rounded-xl px-2 transition active:scale-95 ${
              tool === 'pen'
                ? 'bg-[#7E03FC] text-white shadow-lg shadow-[#7E03FC]/30'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <Pen className="h-5 w-5" />
            <span className="mt-0.5 text-[10px] font-medium">Pen</span>
          </button>

          <button
            onClick={() => {
              setTool('highlighter');
              setShowColors(false);
            }}
            className={`flex h-12 min-w-[48px] flex-col items-center justify-center rounded-xl px-2 transition active:scale-95 ${
              tool === 'highlighter'
                ? 'bg-[#7E03FC] text-white shadow-lg shadow-[#7E03FC]/30'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <Highlighter className="h-5 w-5" />
            <span className="mt-0.5 text-[10px] font-medium">Highlight</span>
          </button>

          <button
            onClick={() => {
              setTool('laser');
              setShowColors(false);
            }}
            className={`flex h-12 min-w-[48px] flex-col items-center justify-center rounded-xl px-2 transition active:scale-95 ${
              tool === 'laser'
                ? 'bg-red-600 text-white shadow-lg shadow-red-600/30'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <Crosshair className="h-5 w-5" />
            <span className="mt-0.5 text-[10px] font-medium">Laser</span>
          </button>

          <button
            onClick={() => {
              setTool('pan');
              setShowColors(false);
            }}
            className={`flex h-12 min-w-[44px] flex-col items-center justify-center rounded-xl px-1.5 transition active:scale-95 ${
              tool === 'pan'
                ? 'bg-[#7E03FC] text-white shadow-lg shadow-[#7E03FC]/30'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <Hand className="h-5 w-5" />
            <span className="mt-0.5 text-[10px] font-medium">Move</span>
          </button>

          <button
            onClick={() => {
              setTool('eraser');
              setShowColors(false);
            }}
            className={`flex h-12 min-w-[48px] flex-col items-center justify-center rounded-xl px-2 transition active:scale-95 ${
              tool === 'eraser'
                ? 'bg-[#7E03FC] text-white shadow-lg shadow-[#7E03FC]/30'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <Eraser className="h-5 w-5" />
            <span className="mt-0.5 text-[10px] font-medium">Eraser</span>
          </button>

          <button
            onClick={() => setShowColors((v) => !v)}
            className="flex h-12 min-w-[48px] flex-col items-center justify-center rounded-xl px-2 text-slate-300 transition active:scale-95 hover:bg-white/10"
          >
            <span
              className="h-5 w-5 rounded-full border-2 border-white shadow-xs"
              style={{ backgroundColor: color }}
            />
            <span className="mt-0.5 text-[10px] font-medium">Style</span>
          </button>

          <button
            onClick={() => undoStroke(currentPage)}
            disabled={pageStrokes.length === 0}
            className="flex h-12 min-w-[48px] flex-col items-center justify-center rounded-xl px-2 text-slate-300 transition active:scale-95 hover:bg-white/10 disabled:opacity-30"
          >
            <Undo2 className="h-5 w-5" />
            <span className="mt-0.5 text-[10px] font-medium">Undo</span>
          </button>
        </div>
      </footer>
    </div>
  );
};
