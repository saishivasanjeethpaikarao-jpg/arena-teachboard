import React from 'react';
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Crosshair, Eraser, EyeOff,
  Hand, Highlighter, Minimize2, Pen, Redo2, Undo2, Video, X,
} from 'lucide-react';
import type { StrokeTool } from '../types';
import { SIZE_RANGES, type ToolSettings } from '../lib/toolSettings';

export const PRESENT_COLORS: { value: string; name: string }[] = [
  { value: '#7E03FC', name: 'Arena Purple' }, { value: '#EF4444', name: 'Red' },
  { value: '#F97316', name: 'Orange' }, { value: '#EAB308', name: 'Yellow' },
  { value: '#16A34A', name: 'Green' }, { value: '#0D9488', name: 'Teal' },
  { value: '#2563EB', name: 'Blue' }, { value: '#1E3A8A', name: 'Navy' },
  { value: '#EC4899', name: 'Pink' }, { value: '#92400E', name: 'Brown' },
  { value: '#111827', name: 'Black' }, { value: '#FFFFFF', name: 'White' },
];

interface PresentToolbarProps {
  currentPage: number; totalPages: number; tool: StrokeTool;
  settings: ToolSettings; styleOpen: boolean; recording: boolean;
  startingRecording: boolean; canUndo: boolean; canRedo: boolean;
  onPrevPage: () => void; onNextPage: () => void;
  onSelectTool: (tool: StrokeTool) => void;
  onToggleStyle: () => void;
  onUpdateSettings: (patch: Partial<ToolSettings>) => void;
  onPickColor: (color: string) => void;
  onUndo: () => void; onRedo: () => void; onRecord: () => void;
  onHide: () => void; onExit: () => void;
}

const baseBtn = 'inline-flex min-h-11 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 text-[10px] font-semibold whitespace-nowrap transition duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#BD62FD] active:scale-95 disabled:cursor-not-allowed disabled:opacity-30 sm:px-2 sm:text-[11px]';
const ghostBtn = `${baseBtn} text-white/75 hover:bg-white/10 hover:text-white`;
const activeBtn = `${baseBtn} bg-[#7E03FC] text-white shadow-lg shadow-[#7E03FC]/40 ring-1 ring-[#BD62FD]/60`;
const divider = 'mx-0.5 hidden h-9 w-px shrink-0 bg-white/10 xl:block';

const TOOLS: { id: StrokeTool; label: string; title: string; icon: React.ElementType; danger?: boolean }[] = [
  { id: 'pen', label: 'Pen', title: 'Pen / pencil', icon: Pen },
  { id: 'highlighter', label: 'Mark', title: 'Highlighter / marker', icon: Highlighter },
  { id: 'laser', label: 'Laser', title: 'Laser pointer', icon: Crosshair, danger: true },
  { id: 'pan', label: 'Move', title: 'Move / pan canvas', icon: Hand },
  { id: 'eraser', label: 'Erase', title: 'Eraser', icon: Eraser },
];

/**
 * Complete Present dock — same tool inventory as the phone dock:
 * Pen, Mark (highlighter), Laser, Move, Erase, Style
 * (colour / pen size / marker size / eraser size / opacity),
 * Undo, Redo, Hide — plus slide navigation, Record and Exit.
 * Nothing from the phone toolset is missing on the laptop.
 */
export const PresentToolbar: React.FC<PresentToolbarProps> = ({
  currentPage, totalPages, tool, settings, styleOpen, recording,
  startingRecording, canUndo, canRedo, onPrevPage, onNextPage,
  onSelectTool, onToggleStyle, onUpdateSettings, onPickColor,
  onUndo, onRedo, onRecord, onHide, onExit,
}) => {
  const color = settings.color;
  return (
    <div role="toolbar" aria-label="Present controls"
      className="fixed bottom-3 left-1/2 z-50 flex w-[min(620px,calc(100vw-16px))] -translate-x-1/2 flex-wrap items-center justify-center gap-x-0.5 gap-y-1.5 rounded-[20px] bg-[#0B0B12]/92 p-1.5 text-white shadow-2xl shadow-black/50 ring-1 ring-white/12 backdrop-blur-xl sm:bottom-5 xl:left-[calc((100vw-456px)/2)] xl:w-max xl:max-w-[calc(100vw-472px)] xl:flex-nowrap xl:gap-x-1 xl:rounded-2xl xl:p-2">
      <div className="order-3 flex items-center gap-0.5 xl:order-1" role="group" aria-label="Slide navigation">
        <button type="button" onClick={onPrevPage} disabled={currentPage <= 1} className={`${ghostBtn} w-10 px-0`} title="Previous slide (Left arrow)" aria-label="Previous slide"><ChevronLeft className="h-5 w-5" /></button>
        <span className="inline-flex min-h-11 min-w-[50px] flex-col items-center justify-center rounded-xl bg-white/[0.07] px-2 leading-none ring-1 ring-white/[0.06]" aria-label={`Slide ${currentPage} of ${totalPages}`}>
          <span className="text-[13px] font-bold tabular-nums">{currentPage} <span className="font-medium text-white/40">/ {totalPages}</span></span>
          <span className="mt-0.5 hidden text-[9px] font-semibold tracking-[0.14em] text-white/40 uppercase xl:block">Slide</span>
        </span>
        <button type="button" onClick={onNextPage} disabled={currentPage >= totalPages} className={`${ghostBtn} w-10 px-0`} title="Next slide (Right arrow)" aria-label="Next slide"><ChevronRight className="h-5 w-5" /></button>
      </div>
      <div className={`${divider} xl:order-2`} aria-hidden="true" />
      <div className="order-1 flex items-center gap-0.5 xl:order-3" role="group" aria-label="Drawing tools">
        {TOOLS.map(({ id, label, title, icon: Icon, danger }) => (
          <button key={id} type="button" onClick={() => onSelectTool(id)} aria-label={title} aria-pressed={tool === id} title={title}
            className={tool === id ? (danger ? `${baseBtn} bg-red-600 text-white shadow-lg shadow-red-600/40 ring-1 ring-red-300/60` : activeBtn) : ghostBtn}>
            <Icon className="h-[18px] w-[18px]" />{label}
          </button>
        ))}
        <div className="relative shrink-0">
          <button type="button" onClick={onToggleStyle} aria-label="Style: colour, size and opacity" aria-expanded={styleOpen} aria-haspopup="true" title="Colour, size and opacity"
            className={styleOpen ? activeBtn : ghostBtn}>
            <span className="flex items-center gap-0.5">
              <span className="h-[18px] w-[18px] rounded-full ring-2 ring-white/80" style={{ backgroundColor: color }} />
              <ChevronDown className={`h-3 w-3 opacity-60 transition-transform duration-150 ${styleOpen ? 'rotate-180' : ''}`} />
            </span>
            Style
          </button>
          {styleOpen && (
            <div role="dialog" aria-label="Colour, size and opacity"
              className="fixed right-2 bottom-[118px] left-2 z-50 max-h-[70dvh] overflow-y-auto sm:absolute sm:right-auto sm:bottom-[calc(100%+14px)] sm:left-1/2 sm:w-[min(92vw,360px)] sm:-translate-x-1/2 rounded-2xl bg-[#12121C]/97 p-3.5 shadow-2xl shadow-black/60 ring-1 ring-white/15 backdrop-blur-xl">
              <div className="mb-2.5 flex items-center justify-between">
                <p className="text-[10px] font-bold tracking-[0.14em] text-white/45 uppercase">Colour</p>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold">
                  <span className="h-3 w-3 rounded-full border border-white/50" style={{ backgroundColor: color }} />{color}
                </span>
              </div>
              <div className="grid grid-cols-6 gap-2">
                {PRESENT_COLORS.map(({ value, name }) => {
                  const selected = color === value;
                  return (
                    <button key={value} type="button" onClick={() => onPickColor(value)} aria-label={name} aria-pressed={selected} title={name}
                      className={`flex h-11 w-11 cursor-pointer items-center justify-center justify-self-center rounded-full transition active:scale-90 ${selected ? 'ring-2 ring-white ring-offset-2 ring-offset-[#12121C]' : 'ring-1 ring-white/25 hover:scale-110'}`}
                      style={{ backgroundColor: value }}>
                      {selected && <Check className={`h-4 w-4 ${value === '#FFFFFF' || value === '#EAB308' ? 'text-slate-900' : 'text-white'}`} strokeWidth={3.5} />}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex items-center gap-2">
                <label className="flex h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-white/10 px-3 text-xs font-semibold hover:bg-white/20" title="Pick any custom colour">
                  <span className="h-5 w-5 shrink-0 rounded-full border border-white/40" style={{ background: 'conic-gradient(#ef4444,#f59e0b,#eab308,#22c55e,#3b82f6,#7e03fc,#ec4899,#ef4444)' }} />
                  Custom colour
                  <input type="color" value={color} onChange={(e) => onPickColor(e.target.value)} className="sr-only" aria-label="Custom colour picker" />
                </label>
                {settings.recentColors.length > 0 && (
                  <div className="flex items-center gap-1.5" aria-label="Recent colours">
                    {settings.recentColors.slice(0, 4).map((recent) => (
                      <button key={recent} type="button" onClick={() => onPickColor(recent)} aria-label={`Recent colour ${recent}`} title={recent}
                        className={`h-9 w-9 cursor-pointer rounded-full border-2 transition active:scale-90 ${color === recent ? 'border-white' : 'border-white/25'}`} style={{ backgroundColor: recent }} />
                    ))}
                  </div>
                )}
              </div>
              <div className="mt-3 space-y-2.5 border-t border-white/10 pt-3">
                {([
                  { key: 'penSize', label: 'Pen size', preview: '#FFFFFF' },
                  { key: 'markerSize', label: 'Marker size', preview: color },
                  { key: 'eraserSize', label: 'Eraser size', preview: '#94A3B8' },
                ] as const).map(({ key, label, preview }) => {
                  const range = SIZE_RANGES[key]; const value = settings[key];
                  const dot = Math.max(4, Math.min(30, Math.round(value * 700)));
                  return (
                    <div key={key} className="flex items-center gap-2.5">
                      <span className="w-[74px] shrink-0 text-[11px] font-semibold text-white/70">{label}</span>
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                        <span className="rounded-full border border-white/40" style={{ width: dot, height: dot, backgroundColor: preview, opacity: key === 'markerSize' ? 0.55 : 1 }} />
                      </span>
                      <input type="range" min={range.min} max={range.max} step={range.step} value={value}
                        onChange={(e) => onUpdateSettings({ [key]: Number(e.target.value) })} aria-label={label} className="h-11 min-w-0 flex-1 accent-[#7E03FC]" />
                      <span className="w-7 shrink-0 text-right text-[11px] font-bold tabular-nums">{Math.round(value * 1000)}</span>
                    </div>
                  );
                })}
                <div className="flex items-center gap-2.5">
                  <span className="w-[74px] shrink-0 text-[11px] font-semibold text-white/70">Opacity</span>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                    <span className="h-5 w-5 rounded-full border border-white/40" style={{ backgroundColor: color, opacity: settings.opacity }} />
                  </span>
                  <input type="range" min={0.1} max={1} step={0.05} value={settings.opacity}
                    onChange={(e) => onUpdateSettings({ opacity: Number(e.target.value) })} aria-label="Pen and marker opacity" className="h-11 min-w-0 flex-1 accent-[#7E03FC]" />
                  <span className="w-7 shrink-0 text-right text-[11px] font-bold tabular-nums">{Math.round(settings.opacity * 100)}%</span>
                </div>
              </div>
              <button type="button" onClick={onToggleStyle} className="mt-3 flex h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[#7E03FC] text-sm font-bold text-white hover:bg-[#6902D4]">
                <X className="h-4 w-4" /> Done
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="order-2 flex items-center gap-0.5 xl:order-4" role="group" aria-label="History">
        <button type="button" onClick={onUndo} disabled={!canUndo} aria-label="Undo" title="Undo" className={ghostBtn}><Undo2 className="h-[18px] w-[18px]" />Undo</button>
        <button type="button" onClick={onRedo} disabled={!canRedo} aria-label="Redo" title="Redo" className={ghostBtn}><Redo2 className="h-[18px] w-[18px]" />Redo</button>
      </div>
      <div className={`${divider} xl:order-5`} aria-hidden="true" />
      <div className="order-4 flex items-center gap-0.5 xl:order-6 xl:gap-1" role="group" aria-label="Session">
        {!recording && (
          <button type="button" onClick={onRecord} disabled={startingRecording} aria-label="Start recording" title="Start recording"
            className={`${baseBtn} flex-row bg-red-600 px-2.5 text-[11px] text-white shadow-lg shadow-red-600/30 hover:bg-red-500 sm:px-3.5 sm:text-xs`}>
            <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-white" /></span>
            <Video className="hidden h-[18px] w-[18px] sm:block" />Record
          </button>
        )}
        <button type="button" onClick={onHide} aria-label="Hide present controls" aria-expanded={true} title="Hide controls — tap the eye to bring them back"
          className={`${baseBtn} bg-white/10 text-white ring-1 ring-white/10 hover:bg-white/20`}>
          <EyeOff className="h-[18px] w-[18px]" />Hide
        </button>
        <button type="button" onClick={onExit} aria-label="Exit present mode" title="Exit Present Mode (Esc)" className={ghostBtn}>
          <Minimize2 className="h-4 w-4" />Exit
        </button>
      </div>
    </div>
  );
};
