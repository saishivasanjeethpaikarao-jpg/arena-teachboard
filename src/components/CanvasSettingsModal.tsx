import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Palette, X } from 'lucide-react';
import type { CanvasPattern, CanvasSettings } from '../types';

interface CanvasSettingsModalProps {
  open: boolean;
  settings: CanvasSettings;
  onChange: (partial: Partial<CanvasSettings>) => void;
  onClose: () => void;
}

const PATTERNS: { id: CanvasPattern; label: string; previewBg: string }[] = [
  { id: 'plain', label: 'Plain', previewBg: '#ffffff' },
  {
    id: 'grid',
    label: 'Grid',
    previewBg:
      'linear-gradient(to right, #e2e8f0 1px, transparent 1px), linear-gradient(to bottom, #e2e8f0 1px, transparent 1px)',
  },
  {
    id: 'dots',
    label: 'Dots',
    previewBg: 'radial-gradient(#94a3b8 1.2px, transparent 1.2px)',
  },
  {
    id: 'ruled',
    label: 'Ruled',
    previewBg: 'linear-gradient(to bottom, transparent 11px, #cbd5e1 12px)',
  },
  {
    id: 'graph',
    label: 'Graph',
    previewBg:
      'linear-gradient(to right, #bfdbfe 1px, transparent 1px), linear-gradient(to bottom, #bfdbfe 1px, transparent 1px)',
  },
  { id: 'blackboard', label: 'Blackboard', previewBg: '#162822' },
];

const BOARD_COLORS = [
  { label: 'Auto', value: 'auto', swatch: '#ffffff' },
  { label: 'Pure White', value: '#FFFFFF', swatch: '#FFFFFF' },
  { label: 'Warm Cream', value: '#FAF8F2', swatch: '#FAF8F2' },
  { label: 'Soft Slate', value: '#F1F5F9', swatch: '#F1F5F9' },
  { label: 'Warm Yellow', value: '#FEFCE8', swatch: '#FEFCE8' },
  { label: 'Mint Paper', value: '#F0FDF4', swatch: '#F0FDF4' },
  { label: 'Ice Blue', value: '#EFF6FF', swatch: '#EFF6FF' },
  { label: 'Chalk Green', value: '#162822', swatch: '#162822' },
  { label: 'Deep Navy', value: '#0F172A', swatch: '#0F172A' },
];

export const CanvasSettingsModal: React.FC<CanvasSettingsModalProps> = ({
  open,
  settings,
  onChange,
  onClose,
}) => {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          onClick={onClose}
        >
          <motion.div
            initial={{ scale: 0.96, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#7E03FC]/10 text-[#7E03FC]">
                  <Palette className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Canvas Settings
                  </h2>
                  <p className="text-xs text-slate-500">
                    Everyone in the room sees background &amp; margin changes at once.
                  </p>
                </div>
              </div>
              <button
                onClick={onClose}
                className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Pattern Picker */}
            <div className="mt-5">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Pattern
              </label>
              <div className="mt-2 grid grid-cols-3 gap-2.5 sm:grid-cols-6">
                {PATTERNS.map((p) => {
                  const selected = settings.pattern === p.id;
                  return (
                    <button
                      key={p.id}
                      onClick={() => {
                        onChange({
                          pattern: p.id,
                          ...(p.id === 'blackboard'
                            ? { boardColor: '#162822' }
                            : settings.boardColor === '#162822'
                              ? { boardColor: 'auto' }
                              : {}),
                        });
                      }}
                      className={`flex cursor-pointer flex-col items-center rounded-xl border p-1.5 transition ${
                        selected
                          ? 'border-[#7E03FC] ring-2 ring-[#7E03FC]/25'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div
                        className="h-11 w-full rounded-lg border border-slate-200"
                        style={{
                          backgroundColor: p.id === 'blackboard' ? '#162822' : '#ffffff',
                          backgroundImage: p.id === 'plain' || p.id === 'blackboard' ? 'none' : p.previewBg,
                          backgroundSize: p.id === 'dots' ? '8px 8px' : '12px 12px',
                        }}
                      />
                      <span className="mt-1.5 text-[11px] font-semibold text-slate-700">
                        {p.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Spacing Slider */}
            <div className="mt-5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Pattern Spacing
                </label>
                <span className="font-mono-code text-xs font-semibold text-slate-600">
                  {settings.spacing}px
                </span>
              </div>
              <input
                type="range"
                min={16}
                max={56}
                step={4}
                value={settings.spacing}
                onChange={(e) => onChange({ spacing: Number(e.target.value) })}
                className="mt-2 w-full accent-[#7E03FC]"
              />
            </div>

            {/* Board Colour */}
            <div className="mt-5">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Board Colour
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2.5">
                {BOARD_COLORS.map((c) => {
                  const active = settings.boardColor === c.value;
                  return (
                    <button
                      key={c.value}
                      onClick={() => onChange({ boardColor: c.value })}
                      title={c.label}
                      className={`flex h-9 cursor-pointer items-center justify-center rounded-full border-2 px-3 text-xs font-semibold transition ${
                        active
                          ? 'border-[#7E03FC] ring-2 ring-[#7E03FC]/25'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                      style={{
                        backgroundColor: c.swatch,
                        color:
                          c.value === '#162822' || c.value === '#0F172A'
                            ? '#ffffff'
                            : '#334155',
                      }}
                    >
                      {c.value === 'auto' ? 'Auto' : ''}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Slide Margin / Scale */}
            <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs font-bold text-slate-800">
                    PDF / PPTX Slide Size on Canvas
                  </span>
                  <p className="text-[11px] text-slate-500">
                    Zoom out (e.g. 70%) to create extra margin space around the locked
                    file for notes.
                  </p>
                </div>
                <span className="font-mono-code text-xs font-bold text-[#7E03FC]">
                  {Math.round(settings.docScale * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={55}
                max={100}
                step={5}
                value={Math.round(settings.docScale * 100)}
                onChange={(e) => onChange({ docScale: Number(e.target.value) / 100 })}
                className="mt-2 w-full accent-[#7E03FC]"
              />
            </div>

            {/* Layout Mode: 1-by-1 vs All Pages Scroll */}
            <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-200 bg-white p-3.5">
              <div>
                <span className="text-xs font-bold text-slate-800">
                  Slide View Mode
                </span>
                <p className="text-[11px] text-slate-500">
                  Show one slide at a time, or stack all pages vertically on one canvas.
                </p>
              </div>
              <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
                <button
                  onClick={() => onChange({ layoutMode: 'single' })}
                  className={`cursor-pointer rounded-md px-3 py-1.5 transition ${
                    (settings.layoutMode || 'continuous') === 'single'
                      ? 'bg-[#7E03FC] text-white'
                      : 'text-slate-600'
                  }`}
                >
                  1-by-1
                </button>
                <button
                  onClick={() => onChange({ layoutMode: 'continuous' })}
                  className={`cursor-pointer rounded-md px-3 py-1.5 transition ${
                    (settings.layoutMode || 'continuous') === 'continuous'
                      ? 'bg-[#7E03FC] text-white'
                      : 'text-slate-600'
                  }`}
                >
                  All Pages
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
