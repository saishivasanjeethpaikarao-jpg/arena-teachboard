import React from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eraser,
  EyeOff,
  Minimize2,
  Pen,
  Redo2,
  Undo2,
  Video,
} from 'lucide-react';
import type { StrokeTool } from '../types';

export const PRESENT_COLORS: { value: string; name: string }[] = [
  { value: '#EF4444', name: 'Red' },
  { value: '#7E03FC', name: 'Violet' },
  { value: '#2563EB', name: 'Blue' },
  { value: '#16A34A', name: 'Green' },
  { value: '#F59E0B', name: 'Amber' },
  { value: '#111827', name: 'Black' },
  { value: '#FFFFFF', name: 'White' },
];

interface PresentToolbarProps {
  currentPage: number;
  totalPages: number;
  tool: StrokeTool;
  color: string;
  colorsOpen: boolean;
  recording: boolean;
  startingRecording: boolean;
  canUndo: boolean;
  onPrevPage: () => void;
  onNextPage: () => void;
  onSelectTool: (tool: StrokeTool) => void;
  onToggleColors: () => void;
  onSelectColor: (color: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onRecord: () => void;
  onHide: () => void;
  onExit: () => void;
}

const baseBtn =
  'inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2 text-[11px] font-semibold whitespace-nowrap transition duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#BD62FD] active:scale-95 disabled:cursor-not-allowed disabled:opacity-30 sm:px-3 sm:text-xs';
const ghostBtn = `${baseBtn} text-white/75 hover:bg-white/10 hover:text-white`;
const activeBtn = `${baseBtn} bg-[#7E03FC] text-white shadow-lg shadow-[#7E03FC]/40 ring-1 ring-[#BD62FD]/60`;
const divider = 'mx-0.5 hidden h-8 w-px shrink-0 bg-white/10 lg:block';

/**
 * Present-mode bottom dock.
 * Groups, left to right: page navigation · drawing tools · undo/redo ·
 * Record / Hide / Exit. On desktop the dock is centred in the space left
 * of the Lecture Plan panel so the two never overlap; on phones it wraps
 * into two tidy rows (tools first, navigation + actions second).
 */
export const PresentToolbar: React.FC<PresentToolbarProps> = ({
  currentPage,
  totalPages,
  tool,
  color,
  colorsOpen,
  recording,
  startingRecording,
  canUndo,
  onPrevPage,
  onNextPage,
  onSelectTool,
  onToggleColors,
  onSelectColor,
  onUndo,
  onRedo,
  onRecord,
  onHide,
  onExit,
}) => (
  <div
    role="toolbar"
    aria-label="Present controls"
    className="fixed bottom-3 left-1/2 z-50 flex w-[min(560px,calc(100vw-16px))] -translate-x-1/2 flex-wrap items-center justify-center gap-x-0.5 gap-y-1.5 lg:gap-x-1.5 rounded-[20px] bg-[#0B0B12]/92 p-1.5 text-white shadow-2xl shadow-black/50 ring-1 ring-white/12 backdrop-blur-xl sm:bottom-5 lg:left-[calc((100vw-456px)/2)] lg:w-max lg:max-w-[calc(100vw-472px)] lg:flex-nowrap lg:gap-x-1.5 lg:rounded-2xl lg:p-2"
  >
    {/* Page navigation */}
    <div className="order-3 flex items-center gap-0.5 lg:order-1" role="group" aria-label="Slide navigation">
      <button
        type="button"
        onClick={onPrevPage}
        disabled={currentPage <= 1}
        className={`${ghostBtn} w-11 px-0`}
        title="Previous slide (Left arrow)"
        aria-label="Previous slide"
      >
        <ChevronLeft className="h-5 w-5" />
      </button>
      <span
        className="inline-flex min-h-11 min-w-[50px] lg:min-w-[58px] flex-col items-center justify-center rounded-xl bg-white/[0.07] px-2 leading-none ring-1 ring-white/[0.06]"
        aria-label={`Slide ${currentPage} of ${totalPages}`}
      >
        <span className="text-[13px] font-bold tabular-nums">
          {currentPage} <span className="font-medium text-white/40">/ {totalPages}</span>
        </span>
        <span className="mt-0.5 hidden text-[9px] font-semibold tracking-[0.14em] text-white/40 uppercase lg:block">
          Slide
        </span>
      </span>
      <button
        type="button"
        onClick={onNextPage}
        disabled={currentPage >= totalPages}
        className={`${ghostBtn} w-11 px-0`}
        title="Next slide (Right arrow)"
        aria-label="Next slide"
      >
        <ChevronRight className="h-5 w-5" />
      </button>
    </div>

    <div className={`${divider} lg:order-2`} aria-hidden="true" />

    {/* Drawing tools */}
    <div className="order-1 flex items-center gap-0.5 lg:order-3" role="group" aria-label="Drawing tools">
      <button
        type="button"
        onClick={() => onSelectTool('pen')}
        aria-label="Pencil"
        aria-pressed={tool === 'pen'}
        title="Pencil"
        className={tool === 'pen' ? activeBtn : ghostBtn}
      >
        <Pen className="h-[18px] w-[18px]" />
        Pencil
      </button>

      <div className="relative shrink-0">
        <button
          type="button"
          onClick={onToggleColors}
          aria-label="Colour"
          aria-expanded={colorsOpen}
          aria-haspopup="true"
          title="Pen colour"
          className={colorsOpen ? activeBtn : ghostBtn}
        >
          <span
            className="h-[18px] w-[18px] rounded-full ring-2 ring-white/80"
            style={{ backgroundColor: color }}
          />
          Colour
          <ChevronDown
            className={`h-3.5 w-3.5 opacity-60 transition-transform duration-150 ${colorsOpen ? 'rotate-180' : ''}`}
          />
        </button>
        {colorsOpen && (
          <div
            role="group"
            aria-label="Pen colour"
            className="absolute bottom-[calc(100%+14px)] -left-16 z-50 w-max sm:left-1/2 sm:-translate-x-1/2 rounded-2xl bg-[#12121C]/97 p-3 shadow-2xl shadow-black/60 ring-1 ring-white/15 backdrop-blur-xl"
          >
            <p className="mb-2 px-0.5 text-[10px] font-bold tracking-[0.14em] text-white/45 uppercase">
              Pen colour
            </p>
            <div className="flex items-center gap-2">
              {PRESENT_COLORS.map(({ value, name }) => {
                const selected = color === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => onSelectColor(value)}
                    aria-label={`${name} pen`}
                    aria-pressed={selected}
                    title={name}
                    className={`flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[#BD62FD] active:scale-90 ${
                      selected
                        ? 'ring-2 ring-white ring-offset-2 ring-offset-[#12121C]'
                        : 'ring-1 ring-white/25 hover:scale-110 hover:ring-white/60'
                    }`}
                    style={{ backgroundColor: value }}
                  >
                    {selected && (
                      <Check
                        className={`h-4 w-4 ${value === '#FFFFFF' || value === '#F59E0B' ? 'text-slate-900' : 'text-white'}`}
                        strokeWidth={3.5}
                      />
                    )}
                  </button>
                );
              })}
            </div>
            <span
              aria-hidden="true"
              className="absolute top-full left-[118px] h-3 w-3 -translate-x-1/2 -translate-y-[7px] rotate-45 sm:left-1/2 bg-[#12121C] ring-r ring-b ring-white/15"
            />
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => onSelectTool('eraser')}
        aria-label="Eraser"
        aria-pressed={tool === 'eraser'}
        title="Eraser"
        className={tool === 'eraser' ? activeBtn : ghostBtn}
      >
        <Eraser className="h-[18px] w-[18px]" />
        Eraser
      </button>
    </div>

    {/* Undo / redo */}
    <div className="order-2 flex items-center gap-0.5 lg:order-4" role="group" aria-label="History">
      <button
        type="button"
        onClick={onUndo}
        disabled={!canUndo}
        aria-label="Undo"
        title="Undo"
        className={`${ghostBtn} w-11 px-0`}
      >
        <Undo2 className="h-[18px] w-[18px]" />
      </button>
      <button
        type="button"
        onClick={onRedo}
        aria-label="Redo"
        title="Redo"
        className={`${ghostBtn} w-11 px-0`}
      >
        <Redo2 className="h-[18px] w-[18px]" />
      </button>
    </div>

    <div className={`${divider} lg:order-5`} aria-hidden="true" />

    {/* Session actions */}
    <div className="order-4 flex items-center gap-0.5 lg:order-6 lg:gap-1" role="group" aria-label="Session">
      {!recording && (
        <button
          type="button"
          onClick={onRecord}
          disabled={startingRecording}
          aria-label="Start recording"
          title="Start recording"
          className={`${baseBtn} bg-red-600 px-2.5 text-white shadow-lg shadow-red-600/30 hover:bg-red-500 sm:px-3.5`}
        >
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-white" />
          </span>
          <Video className="hidden h-[18px] w-[18px] sm:block" />
          Record
        </button>
      )}
      <button
        type="button"
        onClick={onHide}
        aria-label="Hide present controls"
        aria-expanded={true}
        title="Hide controls — tap the eye to bring them back"
        className={`${baseBtn} bg-white/10 text-white ring-1 ring-white/10 hover:bg-white/20`}
      >
        <EyeOff className="h-[18px] w-[18px]" />
        Hide
      </button>
      <button
        type="button"
        onClick={onExit}
        aria-label="Exit present mode"
        title="Exit Present Mode (Esc)"
        className={ghostBtn}
      >
        <Minimize2 className="h-4 w-4" />
        Exit
      </button>
    </div>
  </div>
);
