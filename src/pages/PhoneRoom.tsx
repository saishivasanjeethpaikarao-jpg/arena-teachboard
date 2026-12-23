import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  Eraser,
  EyeOff,
  FilePlus2,
  FolderOpen,
  Grid,
  Hand,
  Highlighter,
  Library,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Pen,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Undo2,
  User as UserIcon,
  X,
  ZoomIn,
  ZoomOut,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { ContinuousCanvas } from '../components/ContinuousCanvas';
import { DraggableShowToolsButton } from '../components/DraggableShowToolsButton';
import { SlideCanvas } from '../components/SlideCanvas';
import { useToast } from '../components/ToastProvider';
import { trackEvent } from '../lib/analytics';
import { exportAnnotatedPdf, loadPdfDocument, type PDFDocProxy } from '../lib/pdfRenderer';
import { useRoomSocket } from '../lib/useRoomSocket';
import type { CanvasPattern, StrokeTool } from '../types';
import {
  loadToolSettings,
  saveToolSettings,
  sizeForTool,
  withRecentColor,
  SIZE_RANGES,
  type ToolSettings,
} from '../lib/toolSettings';

interface PhoneRoomProps {
  code: string;
  onNavigate: (path: string) => void;
}

const PALETTE = [
  { name: 'Arena Purple', value: '#7E03FC' },
  { name: 'Red', value: '#EF4444' },
  { name: 'Orange', value: '#F97316' },
  { name: 'Yellow', value: '#EAB308' },
  { name: 'Green', value: '#16A34A' },
  { name: 'Teal', value: '#0D9488' },
  { name: 'Blue', value: '#2563EB' },
  { name: 'Navy', value: '#1E3A8A' },
  { name: 'Pink', value: '#EC4899' },
  { name: 'Brown', value: '#92400E' },
  { name: 'Black', value: '#111827' },
  { name: 'White', value: '#FFFFFF' },
];

const PATTERNS: { id: CanvasPattern; label: string }[] = [
  { id: 'plain', label: 'Plain' },
  { id: 'grid', label: 'Grid' },
  { id: 'dots', label: 'Dots' },
  { id: 'ruled', label: 'Ruled' },
  { id: 'blackboard', label: 'Board' },
];

function hapticTap() {
  try {
    navigator.vibrate?.(8);
  } catch {
    // Ignore
  }
}

export const PhoneRoom: React.FC<PhoneRoomProps> = ({ code, onNavigate }) => {
  const { toast, confirm } = useToast();
  const {
    connected,
    error,
    roomState,
    remoteActiveStrokes,
    laserPoint,
    viewport,
    remotePresent,
    changePage,
    emitStrokeStart,
    emitStrokePoints,
    emitStrokeEnd,
    emitStrokeCancel,
    emitLaserMove,
    emitLaserEnd,
    undoStroke,
    localUndoPage,
    redoStroke,
    clearPage,
    emitTogglePresent,
    recordingState,
    emitRecordingCommand,
    updateCanvasSettings,
    updateViewport,
    animateViewportTo,
    animateZoomBy,
  } = useRoomSocket(code, 'phone');

  const [pdf, setPdf] = useState<PDFDocProxy | null>(null);
  // Tool settings are remembered on this phone (colour, recent colours,
  // pen/marker/eraser sizes, opacity) so the teacher sets them once.
  const [toolSettings, setToolSettings] = useState<ToolSettings>(loadToolSettings);
  const [tool, setTool] = useState<StrokeTool>(() => loadToolSettings().tool);
  const color = toolSettings.color;
  const updateToolSettings = (patch: Partial<ToolSettings>) =>
    setToolSettings((prev) => {
      const next = { ...prev, ...patch };
      saveToolSettings(next);
      return next;
    });
  const pickColor = (value: string) => {
    setToolSettings((prev) => {
      const next = withRecentColor(prev, value);
      saveToolSettings(next);
      return next;
    });
    if (tool === 'eraser' || tool === 'laser' || tool === 'pan') {
      selectTool('pen');
    }
  };
  const selectTool = (next: StrokeTool) => {
    setTool(next);
    if (next === 'pen' || next === 'highlighter' || next === 'eraser') {
      updateToolSettings({ tool: next });
    }
  };
  const [showColors, setShowColors] = useState(false);
  const [showSlideJump, setShowSlideJump] = useState(false);
  const [showControlsSheet, setShowControlsSheet] = useState(false);
  const [mobileFullscreen, setMobileFullscreen] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [addingBlank, setAddingBlank] = useState(false);
  const [exporting, setExporting] = useState(false);

  const loadedFileVersionRef = useRef<number>(0);

  useEffect(() => {
    trackEvent('phone_joined');
  }, [code]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && mobileFullscreen) {
        setMobileFullscreen(false);
        setDockCollapsed(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [mobileFullscreen]);

  const toggleMobileFullscreen = async () => {
    hapticTap();
    if (!mobileFullscreen) {
      setMobileFullscreen(true);
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        // iOS Safari may block requestFullscreen; UI still enters full-bleed mode
      }
    } else {
      setMobileFullscreen(false);
      setDockCollapsed(false);
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
    }
  };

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
      const res = await fetch(`/api/rooms/${code}/blank-page`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        toast.success('Work Done', `Added blank Slide ${data.totalPages}.`);
      } else {
        toast.error('Action Failed', data.error || 'Could not add blank slide.');
      }
    } catch {
      toast.error('Network Error', 'Could not reach server to add slide.');
    } finally {
      setAddingBlank(false);
    }
  };

  const handleExportPdf = async () => {
    if (!roomState?.hasFile || exporting) return;
    setExporting(true);
    try {
      await exportAnnotatedPdf(
        `/api/rooms/${code}/file?v=${roomState.fileVersion}`,
        roomState.strokesByPage,
        roomState.fileName || `${roomState.title || 'teach-board'}.pdf`,
        roomState.canvasSettings?.docScale ?? 0.85
      );
      trackEvent('pdf_exported');
      toast.success('PDF Exported', 'Annotated slides downloaded to your phone.');
    } catch {
      toast.error('Export Failed', 'Could not export annotated PDF.');
    } finally {
      setExporting(false);
    }
  };

  const currentPage = roomState?.currentPage || 1;
  const totalPages = pdf?.numPages || roomState?.totalPages || 0;
  const pageStrokes = roomState?.strokesByPage[String(currentPage)] || [];
  // Undo targets the latest stroke on ANY page: drawing on a visible
  // locked slide that is not currentPage left Undo disabled.
  const undoPage = (() => {
    if (pageStrokes.length) return currentPage;
    let bestPage = 0; let bestAt = -1;
    for (const [key, list] of Object.entries(roomState?.strokesByPage || {})) {
      for (const s of list) { const at = Number(String(s.id).split('-')[0]) || 0; if (at >= bestAt) { bestAt = at; bestPage = Number(key); } }
    }
    return bestPage;
  })();
  // Phone Undo must enable the moment a stroke is drawn here, even if
  // a state sync has not caught up (v2.34 local ledger).
  const effectiveUndoPage = localUndoPage || undoPage; // just-drawn page first
  const redoCount = roomState?.redoCountByPage?.[String(currentPage)] || 0;
  const canvasSettings = roomState?.canvasSettings || {
    pattern: 'grid' as const,
    spacing: 32,
    boardColor: 'auto',
    docScale: 0.85,
    layoutMode: 'continuous' as const,
  };

  const activeRemoteList = Object.values(remoteActiveStrokes)
    .filter((entry) => entry.page === currentPage)
    .map((entry) => entry.stroke);
  const activeLaser =
    laserPoint && laserPoint.page === currentPage ? laserPoint.point : null;

  const currentStrokeSize = sizeForTool(toolSettings, tool);
  const currentOpacity =
    tool === 'highlighter'
      ? Math.min(toolSettings.opacity, 0.6)
      : toolSettings.opacity;

  if (error) {
    return (
      <div className="flex h-[100dvh] flex-col items-center justify-center bg-slate-950 p-6 text-center text-white">
        <AlertCircle className="h-10 w-10 text-red-400" />
        <h2 className="font-display mt-3 text-lg font-bold">Room Not Found</h2>
        <p className="mt-1 text-sm text-slate-400">{error}</p>
        <button
          onClick={() => onNavigate('/join')}
          className="mt-5 min-h-[44px] rounded-xl bg-[#7E03FC] px-5 py-3 text-sm font-semibold text-white"
        >
          Enter Another Code
        </button>
      </div>
    );
  }

  return (
    <div className="touch-draw-surface relative flex h-[100dvh] flex-col overflow-hidden bg-slate-950 text-white">
      {/* One stable top bar in normal + fullscreen: same controls, same
          place, same size, so options never jump or change between modes. */}
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-slate-900/95 px-2.5 backdrop-blur-md">
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={() => onNavigate('/')}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-slate-200 active:bg-white/20"
              aria-label="Back to Workspace"
              title="Workspace"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${
                connected
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
              aria-live="polite"
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  connected ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                }`}
              />
              <span className="font-mono-code tracking-wider text-white">{code}</span>
            </span>
          </div>

          {totalPages > 0 && (
            <div className="flex shrink-0 items-center gap-0.5 rounded-full bg-white/10 p-0.5">
              <button
                onClick={() => {
                  if (currentPage > 1) {
                    hapticTap();
                    changePage(currentPage - 1);
                  }
                }}
                disabled={currentPage <= 1}
                className="flex h-9 w-9 items-center justify-center rounded-full text-white active:bg-white/20 disabled:opacity-30"
                aria-label="Previous slide"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <button
                onClick={() => {
                  hapticTap();
                  setShowSlideJump((v) => !v);
                }}
                className="font-mono-code min-w-[52px] rounded-full px-2 py-1 text-center text-xs font-bold whitespace-nowrap active:bg-white/15"
                aria-label={`Jump to slide, currently ${currentPage} of ${totalPages}`}
              >
                {currentPage}/{totalPages}
              </button>

              <button
                onClick={() => {
                  if (currentPage < totalPages) {
                    hapticTap();
                    changePage(currentPage + 1);
                  }
                }}
                disabled={currentPage >= totalPages}
                className="flex h-9 w-9 items-center justify-center rounded-full text-white active:bg-white/20 disabled:opacity-30"
                aria-label="Next slide"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={toggleMobileFullscreen}
              className="flex h-9 w-[68px] shrink-0 items-center justify-center gap-1 rounded-lg bg-[#7E03FC] px-2 text-[11px] font-semibold whitespace-nowrap text-white active:bg-[#6902D4]"
              aria-label={mobileFullscreen ? 'Exit full screen' : 'Enter full screen mode'}
            >
              {mobileFullscreen ? (
                <Minimize2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{mobileFullscreen ? 'Exit' : 'Full'}</span>
            </button>
            <button
              onClick={() => {
                hapticTap();
                setShowControlsSheet(true);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-white active:bg-white/20"
              aria-label="Open teacher controls"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          </div>
      </header>

      {recordingState.status !== 'idle' && (
        <div className="pointer-events-none fixed top-[60px] right-2 z-40 flex justify-end">
          <div className="pointer-events-auto flex h-11 items-center gap-2 rounded-full bg-slate-900/94 pr-1.5 pl-3 text-white shadow-lg ring-1 ring-white/20 backdrop-blur-md" role="status" aria-live="polite">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${recordingState.status === 'paused' ? 'bg-amber-400' : 'bg-red-500 animate-pulse'}`} />
            <span className="text-xs font-bold whitespace-nowrap">
              {recordingState.status === 'paused' ? 'Paused' : 'Recording'}{' '}
              <span className="font-mono-code tabular-nums">
                {String(Math.floor(recordingState.seconds / 60)).padStart(2, '0')}:{String(recordingState.seconds % 60).padStart(2, '0')}
              </span>
            </span>
            <button
              onClick={() => {
                hapticTap();
                emitRecordingCommand(recordingState.status === 'paused' ? 'resume' : 'pause');
              }}
              className={`inline-flex h-9 min-w-[76px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-xs font-bold text-white transition active:scale-95 ${recordingState.status === 'paused' ? 'bg-emerald-600 active:bg-emerald-500' : 'bg-amber-500 active:bg-amber-400'}`}
              aria-label={recordingState.status === 'paused' ? 'Resume recording' : 'Pause recording'}
              title={recordingState.status === 'paused' ? 'Resume the same recording' : 'Pause recording'}
            >
              {recordingState.status === 'paused' ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4 fill-current" />}
              {recordingState.status === 'paused' ? 'Play' : 'Pause'}
            </button>
          </div>
        </div>
      )}

      {/* Full-Screen Slide Drawing Area */}
      <main
        className="relative flex flex-1 items-center justify-center overflow-hidden p-1 sm:p-2"
      >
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
              className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#7E03FC] px-4 py-2.5 text-xs font-semibold text-white"
            >
              <FilePlus2 className="h-4 w-4" />
              Start Blank Whiteboard
            </button>
          </div>
        ) : canvasSettings.layoutMode === 'continuous' && pdf ? (
          <ContinuousCanvas
            pdf={pdf}
            totalPages={totalPages}
            currentPage={currentPage}
            strokesByPage={roomState.strokesByPage}
            remoteActiveStrokes={remoteActiveStrokes}
            canvasSettings={canvasSettings}
            viewport={viewport}
            laserPoint={laserPoint}
            interactive={true}
            tool={tool}
            color={color}
            strokeSize={currentStrokeSize}
            strokeOpacity={currentOpacity}
            onStrokeStart={(pageNum, stroke) => {
              setShowColors(false);
              emitStrokeStart(pageNum, stroke);
            }}
            onStrokePoints={(pageNum, strokeId, points) =>
              emitStrokePoints(pageNum, strokeId, points)
            }
            onStrokeEnd={(pageNum, stroke) => emitStrokeEnd(pageNum, stroke)}
            onStrokeCancel={emitStrokeCancel}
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
            canvasSettings={canvasSettings}
            viewport={viewport}
            laserPoint={activeLaser}
            interactive={true}
            tool={tool}
            color={color}
            strokeSize={currentStrokeSize}
            strokeOpacity={currentOpacity}
            onStrokeStart={(stroke) => {
              setShowColors(false);
              emitStrokeStart(currentPage, stroke);
            }}
            onStrokePoints={(strokeId, points) =>
              emitStrokePoints(currentPage, strokeId, points)
            }
            onStrokeEnd={(stroke) => emitStrokeEnd(currentPage, stroke)}
            onStrokeCancel={emitStrokeCancel}
            onLaserMove={(point) => emitLaserMove(currentPage, point)}
            onLaserEnd={emitLaserEnd}
            onViewportChange={updateViewport}
          />
        )}

        {/* Quick Floating Zoom Pill (compact bottom-right corner on canvas) */}
        {roomState?.hasFile && !dockCollapsed && (
          <div className="absolute right-2.5 bottom-2.5 z-20 flex h-9 items-center gap-0.5 rounded-full bg-slate-900/80 px-1 text-xs font-semibold text-white shadow-lg ring-1 ring-white/15 backdrop-blur-md">
            <button
              onClick={() => {
                hapticTap();
                animateZoomBy(-0.2);
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full active:bg-white/15"
              aria-label="Zoom out"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="font-mono-code min-w-[48px] text-center tabular-nums">
              {Math.round(viewport.zoom * 100)}%
            </span>
            <button
              onClick={() => {
                hapticTap();
                animateZoomBy(0.2);
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full active:bg-white/15"
              aria-label="Zoom in"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Slide Jump Grid Popover */}
        <AnimatePresence>
          {showSlideJump && totalPages > 0 && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="absolute top-14 left-1/2 z-40 w-[92%] max-w-sm -translate-x-1/2 rounded-2xl border border-white/15 bg-slate-900/95 p-4 shadow-2xl backdrop-blur-md"
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  Jump to Slide ({totalPages})
                </span>
                <button
                  onClick={() => setShowSlideJump(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 active:bg-white/10"
                  aria-label="Close slide jump"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid max-h-56 grid-cols-5 gap-2 overflow-y-auto">
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((num) => {
                  const hasInk = (roomState?.strokesByPage[String(num)]?.length || 0) > 0;
                  return (
                    <button
                      key={num}
                      onClick={() => {
                        hapticTap();
                        changePage(num);
                        setShowSlideJump(false);
                      }}
                      className={`relative flex h-11 items-center justify-center rounded-xl text-xs font-bold transition active:scale-95 ${
                        num === currentPage
                          ? 'bg-[#7E03FC] text-white'
                          : 'bg-white/10 text-slate-200'
                      }`}
                    >
                      {num}
                      {hasInk && (
                        <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Colour, size & opacity popover. Stays open while adjusting so
            the teacher can compare sizes; Done or Style closes it. */}
        <AnimatePresence>
          {showColors && (
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.98 }}
              transition={{ duration: 0.15 }}
              className="absolute bottom-3 left-1/2 z-40 max-h-[calc(100%-1.5rem)] w-[min(92vw,360px)] -translate-x-1/2 overflow-y-auto rounded-2xl border border-white/15 bg-slate-900/95 px-4 py-3.5 shadow-2xl backdrop-blur-md"
              role="dialog"
              aria-label="Colour and size settings"
            >
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-xs font-bold tracking-wide text-slate-300">
                  Colour
                </span>
                <span
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-white"
                  aria-live="polite"
                >
                  <span
                    className="h-3 w-3 rounded-full border border-white/50"
                    style={{ backgroundColor: color }}
                  />
                  {color}
                </span>
              </div>

              <div className="grid grid-cols-6 gap-2">
                {PALETTE.map((swatch) => {
                  const selected = color === swatch.value;
                  return (
                    <button
                      key={swatch.value}
                      onClick={() => {
                        hapticTap();
                        pickColor(swatch.value);
                      }}
                      aria-label={swatch.name}
                      aria-pressed={selected}
                      title={swatch.name}
                      className={`flex h-11 w-11 items-center justify-center justify-self-center rounded-full border-2 transition active:scale-90 ${
                        selected
                          ? 'border-white ring-2 ring-[#7E03FC]'
                          : 'border-white/25'
                      }`}
                      style={{ backgroundColor: swatch.value }}
                    >
                      {selected && (
                        <Check
                          className={`h-4 w-4 ${
                            swatch.value === '#FFFFFF' || swatch.value === '#EAB308'
                              ? 'text-slate-900'
                              : 'text-white'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mt-3 flex items-center gap-2">
                <label
                  className="flex h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-white/10 px-3 text-xs font-semibold text-white active:bg-white/20"
                  title="Pick any custom colour"
                >
                  <span
                    className="h-5 w-5 shrink-0 rounded-full border border-white/40"
                    style={{
                      background:
                        'conic-gradient(#ef4444,#f59e0b,#eab308,#22c55e,#3b82f6,#7e03fc,#ec4899,#ef4444)',
                    }}
                  />
                  Custom colour
                  <input
                    type="color"
                    value={color}
                    onChange={(e) => pickColor(e.target.value)}
                    className="sr-only"
                    aria-label="Custom colour picker"
                  />
                </label>
                {toolSettings.recentColors.length > 0 && (
                  <div className="flex items-center gap-1.5" aria-label="Recent colours">
                    {toolSettings.recentColors.slice(0, 4).map((recent) => (
                      <button
                        key={recent}
                        onClick={() => {
                          hapticTap();
                          pickColor(recent);
                        }}
                        aria-label={`Recent colour ${recent}`}
                        title={recent}
                        className={`h-9 w-9 rounded-full border-2 transition active:scale-90 ${
                          color === recent ? 'border-white' : 'border-white/25'
                        }`}
                        style={{ backgroundColor: recent }}
                      />
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-3 space-y-2.5 border-t border-white/10 pt-3">
                {(
                  [
                    { key: 'penSize', label: 'Pen size', preview: '#FFFFFF' },
                    { key: 'markerSize', label: 'Marker size', preview: color },
                    { key: 'eraserSize', label: 'Eraser size', preview: '#94A3B8' },
                  ] as const
                ).map(({ key, label, preview }) => {
                  const range = SIZE_RANGES[key];
                  const value = toolSettings[key];
                  const dot = Math.max(
                    4,
                    Math.min(30, Math.round(value * 700))
                  );
                  return (
                    <div key={key} className="flex items-center gap-2.5">
                      <span className="w-[74px] shrink-0 text-[11px] font-semibold text-slate-300">
                        {label}
                      </span>
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                        <span
                          className="rounded-full border border-white/40"
                          style={{
                            width: dot,
                            height: dot,
                            backgroundColor: preview,
                            opacity: key === 'markerSize' ? 0.55 : 1,
                          }}
                        />
                      </span>
                      <input
                        type="range"
                        min={range.min}
                        max={range.max}
                        step={range.step}
                        value={value}
                        onChange={(e) =>
                          updateToolSettings({ [key]: Number(e.target.value) })
                        }
                        aria-label={label}
                        className="h-11 min-w-0 flex-1 accent-[#7E03FC]"
                      />
                      <span className="w-7 shrink-0 text-right text-[11px] font-bold text-white tabular-nums">
                        {Math.round(value * 1000)}
                      </span>
                    </div>
                  );
                })}

                <div className="flex items-center gap-2.5">
                  <span className="w-[74px] shrink-0 text-[11px] font-semibold text-slate-300">
                    Opacity
                  </span>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                    <span
                      className="h-5 w-5 rounded-full border border-white/40"
                      style={{ backgroundColor: color, opacity: toolSettings.opacity }}
                    />
                  </span>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={toolSettings.opacity}
                    onChange={(e) =>
                      updateToolSettings({ opacity: Number(e.target.value) })
                    }
                    aria-label="Pen and marker opacity"
                    className="h-11 min-w-0 flex-1 accent-[#7E03FC]"
                  />
                  <span className="w-7 shrink-0 text-right text-[11px] font-bold text-white tabular-nums">
                    {Math.round(toolSettings.opacity * 100)}%
                  </span>
                </div>
              </div>

              <button
                onClick={() => {
                  hapticTap();
                  setShowColors(false);
                }}
                className="mt-3 flex h-11 w-full items-center justify-center rounded-xl bg-[#7E03FC] text-sm font-bold text-white active:bg-[#6902D4]"
              >
                Done
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Collapsible Floating Pen Pill when Dock is Hidden in Fullscreen */}
      {dockCollapsed ? (
        <DraggableShowToolsButton
          label="Show Tools"
          onShow={() => {
            hapticTap();
            setDockCollapsed(false);
          }}
        />
      ) : (
        /* Accessible Drawing Toolbar (floating pill in Fullscreen, full dock otherwise) */
        <footer className="shrink-0 border-t border-white/10 bg-slate-900/95 px-1 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] backdrop-blur-md">
          {/* All 9 tools fit on one phone row (Pen Mark Laser Move Erase
              Style Undo Redo Hide) — grid, no cut-off Hide, no scroll
              needed. touch-pan-x kept as swipe fallback on tiny screens. */}
          <div className="mx-auto grid max-w-lg touch-pan-x grid-cols-9 items-center gap-0.5 overflow-x-auto">
            {[
              { id: 'pen' as StrokeTool, label: 'Pen', icon: Pen, activeBg: 'bg-[#7E03FC]' },
              {
                id: 'highlighter' as StrokeTool,
                label: 'Mark',
                icon: Highlighter,
                activeBg: 'bg-[#7E03FC]',
              },
              {
                id: 'laser' as StrokeTool,
                label: 'Laser',
                icon: Crosshair,
                activeBg: 'bg-red-600',
              },
              { id: 'pan' as StrokeTool, label: 'Move', icon: Hand, activeBg: 'bg-[#7E03FC]' },
              {
                id: 'eraser' as StrokeTool,
                label: 'Erase',
                icon: Eraser,
                activeBg: 'bg-[#7E03FC]',
              },
            ].map((item) => {
              const active = tool === item.id;
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    hapticTap();
                    selectTool(item.id);
                    setShowColors(false);
                  }}
                  aria-label={item.label}
                  title={item.label}
                  aria-pressed={active}
                  className={`flex h-11 min-w-0 flex-col items-center justify-center rounded-xl px-1 transition active:scale-95 ${
                    active ? `${item.activeBg} text-white shadow-lg` : 'text-slate-300'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span className="mt-0.5 text-[9px] font-medium">
                    {item.label}
                  </span>
                </button>
              );
            })}

            <button
              onClick={() => {
                hapticTap();
                setShowColors((v) => !v);
              }}
              aria-label="Colour, size and opacity"
              title="Colour, size and opacity"
              aria-expanded={showColors}
              className="flex h-11 min-w-0 flex-col items-center justify-center rounded-xl px-1 text-slate-300 transition active:scale-95"
            >
              <span
                className="h-4 w-4 rounded-full border-2 border-white shadow-xs"
                style={{ backgroundColor: color }}
              />
              <span className="mt-0.5 text-[9px] font-medium">Style</span>
            </button>

            <button
              onClick={() => {
                hapticTap();
                if (effectiveUndoPage) undoStroke(effectiveUndoPage);
              }}
              disabled={effectiveUndoPage === 0}
              aria-label="Undo last stroke"
              title="Undo"
              className="flex h-11 min-w-0 flex-col items-center justify-center rounded-xl px-1 text-slate-300 transition active:scale-95 disabled:opacity-30"
            >
              <Undo2 className="h-4 w-4" />
              <span className="mt-0.5 text-[9px] font-medium">Undo</span>
            </button>

            <button
              onClick={() => {
                hapticTap();
                redoStroke(currentPage);
              }}
              disabled={redoCount === 0}
              aria-label="Redo stroke"
              title="Redo"
              className="flex h-11 min-w-0 flex-col items-center justify-center rounded-xl px-1 text-slate-300 transition active:scale-95 disabled:opacity-30"
            >
              <Redo2 className="h-4 w-4" />
              <span className="mt-0.5 text-[9px] font-medium">Redo</span>
            </button>

            <button
                onClick={() => {
                  hapticTap();
                  setShowColors(false);
                  setShowSlideJump(false);
                  setDockCollapsed(true);
                }}
                aria-label="Hide drawing tools"
              title="Hide tools"
                aria-expanded={true}
                className="flex h-11 min-w-0 flex-col items-center justify-center rounded-xl bg-white/10 px-1 text-white transition active:scale-95"
              >
                <EyeOff className="h-4 w-4" />
                <span className="mt-0.5 text-[9px] font-bold">
                  Hide
                </span>
              </button>
          </div>
        </footer>
      )}

      {/* Mobile Teacher Controls Bottom Sheet */}
      <AnimatePresence>
        {showControlsSheet && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-end bg-black/60 backdrop-blur-xs"
            onClick={() => setShowControlsSheet(false)}
          >
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 320 }}
              onClick={(e) => e.stopPropagation()}
              className="max-h-[85dvh] w-full overflow-y-auto rounded-t-3xl border-t border-white/15 bg-slate-900 p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-white"
            >
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-display text-base font-bold">Mobile Teacher Controls</h2>
                <button
                  onClick={() => setShowControlsSheet(false)}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10"
                  aria-label="Close controls"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  onClick={() => {
                    hapticTap();
                    emitTogglePresent(!remotePresent);
                    setShowControlsSheet(false);
                  }}
                  className={`flex min-h-[48px] items-center justify-center gap-2 rounded-xl px-3 text-xs font-semibold ${
                    remotePresent ? 'bg-[#7E03FC] text-white' : 'bg-white/10 text-white'
                  }`}
                >
                  {remotePresent ? (
                    <>
                      <Minimize2 className="h-4 w-4" />
                      Exit Laptop Present
                    </>
                  ) : (
                    <>
                      <Maximize2 className="h-4 w-4" />
                      Present on Laptop
                    </>
                  )}
                </button>

                <button
                  onClick={() => {
                    hapticTap();
                    handleAddBlankSlide();
                    setShowControlsSheet(false);
                  }}
                  disabled={addingBlank}
                  className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-white/10 px-3 text-xs font-semibold text-white"
                >
                  <FilePlus2 className="h-4 w-4" />
                  Blank Slide
                </button>

                <button
                  onClick={async () => {
                    hapticTap();
                    setShowControlsSheet(false);
                    const ok = await confirm({
                      title: `Clear Slide ${currentPage}?`,
                      message: 'Erase all drawings on the current slide across phone and laptop.',
                      confirmLabel: 'Clear Slide',
                      destructive: true,
                    });
                    if (!ok) return;
                    clearPage(currentPage);
                    toast.success('Work Done', `Slide ${currentPage} cleared.`);
                  }}
                  disabled={pageStrokes.length === 0}
                  className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-red-500/20 px-3 text-xs font-semibold text-red-300 disabled:opacity-40"
                >
                  <Trash2 className="h-4 w-4" />
                  Clear This Slide
                </button>

                <button
                  onClick={() => {
                    hapticTap();
                    handleExportPdf();
                  }}
                  disabled={!roomState?.hasFile || exporting}
                  className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-emerald-500/20 px-3 text-xs font-semibold text-emerald-300 disabled:opacity-40"
                >
                  <Download className="h-4 w-4" />
                  {exporting ? 'Exporting...' : 'Download PDF'}
                </button>
              </div>

              <div className="mt-4 space-y-3 rounded-2xl bg-white/5 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-300">Slide Fit</span>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => updateCanvasSettings({ docScale: 1 })}
                      className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold ${
                        canvasSettings.docScale >= 0.99
                          ? 'bg-[#7E03FC] text-white'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      Full Slide
                    </button>
                    <button
                      onClick={() => updateCanvasSettings({ docScale: 0.85 })}
                      className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold ${
                        canvasSettings.docScale < 0.99
                          ? 'bg-[#7E03FC] text-white'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      On Canvas
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-300">Page Flow</span>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => updateCanvasSettings({ layoutMode: 'single' })}
                      className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold ${
                        (canvasSettings.layoutMode || 'continuous') === 'single'
                          ? 'bg-[#7E03FC] text-white'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      1-by-1
                    </button>
                    <button
                      onClick={() => updateCanvasSettings({ layoutMode: 'continuous' })}
                      className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold ${
                        (canvasSettings.layoutMode || 'continuous') === 'continuous'
                          ? 'bg-[#7E03FC] text-white'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      All Pages
                    </button>
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                    <Grid className="h-3.5 w-3.5" />
                    Canvas Pattern
                  </div>
                  <div className="grid grid-cols-5 gap-1.5">
                    {PATTERNS.map((p) => (
                      <button
                        key={p.id}
                        onClick={() =>
                          updateCanvasSettings({
                            pattern: p.id,
                            ...(p.id === 'blackboard'
                              ? { boardColor: '#162822' }
                              : canvasSettings.boardColor === '#162822'
                                ? { boardColor: 'auto' }
                                : {}),
                          })
                        }
                        className={`min-h-[36px] rounded-lg text-[11px] font-semibold ${
                          canvasSettings.pattern === p.id
                            ? 'bg-[#7E03FC] text-white'
                            : 'bg-white/10 text-slate-300'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  onClick={() => {
                    hapticTap();
                    animateViewportTo({ zoom: 1, panX: 0, panY: 0 });
                    setShowControlsSheet(false);
                  }}
                  className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl bg-white/10 text-xs font-semibold text-slate-200"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset Zoom &amp; Position ({Math.round(viewport.zoom * 100)}%)
                </button>
              </div>

              {/* Quick Workspace Section Navigation from Phone */}
              <div className="mt-4 grid grid-cols-3 gap-2 border-t border-white/10 pt-4">
                <button
                  onClick={() => {
                    setShowControlsSheet(false);
                    onNavigate('/');
                  }}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-white/10 px-2 text-xs font-semibold text-slate-200 active:bg-white/20"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#7E03FC]" />
                  Rooms
                </button>
                <button
                  onClick={() => {
                    setShowControlsSheet(false);
                    onNavigate('/?tab=library');
                  }}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-white/10 px-2 text-xs font-semibold text-slate-200 active:bg-white/20"
                >
                  <Library className="h-3.5 w-3.5 text-[#7E03FC]" />
                  Library
                </button>
                <button
                  onClick={() => {
                    setShowControlsSheet(false);
                    onNavigate('/?tab=profile');
                  }}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-white/10 px-2 text-xs font-semibold text-slate-200 active:bg-white/20"
                >
                  <UserIcon className="h-3.5 w-3.5 text-[#7E03FC]" />
                  Profile
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
