import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { PDFDocProxy } from '../lib/pdfRenderer';
import {
  buildProLecturePlan,
  estimateSpeakingSeconds,
  formatSpeakingTime,
  requestAiLecturePlan,
  extractSlideTexts,
  LECTURE_PLAN_MAX_SLIDES,
  parsePlanText,
  sanitizeCueText,
} from '../lib/lecturePlan';

type PlanSource = 'ai' | 'auto' | 'manual' | 'none';

interface StoredCue {
  points: string[];
  index: number;
  open: boolean;
  source: PlanSource;
  fileKey: string;
  followSlide: boolean;
  clearedForFileKey?: string;
  /** 2 = story script format; older auto plans regenerate. */
  planVersion?: number;
  fontScale?: number;
}

interface LectureCuePanelProps {
  code: string;
  pdf: PDFDocProxy | null;
  /** Changes whenever a new PPT/PDF is opened in this room. */
  fileKey: string;
  fileName: string | null;
  currentPage: number;
  presentMode: boolean;
  /** Present-mode Hide: panel and pill must disappear completely. */
  presentControlsHidden: boolean;
  recordSource: 'tab' | 'window' | 'screen';
}

const storageKey = (code: string) => `teachboard-lecture-cue:${code}`;

function loadStored(code: string): StoredCue {
  const fallback: StoredCue = {
    points: [],
    index: 0,
    open: false,
    source: 'none',
    fileKey: '',
    followSlide: true,
    fontScale: 1,
  };
  try {
    const raw = localStorage.getItem(storageKey(code));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<StoredCue>;
    return {
      // Strip any box/garble characters saved by an older build.
      points: Array.isArray(parsed.points)
        ? parsed.points
            .filter((p) => typeof p === 'string')
            .map((p) => p.split('\n').map(sanitizeCueText).filter(Boolean).join('\n'))
            .filter(Boolean)
        : [],
      index: typeof parsed.index === 'number' ? parsed.index : 0,
      open: Boolean(parsed.open),
      source: parsed.source === 'ai' || parsed.source === 'auto' || parsed.source === 'manual' ? parsed.source : 'none',
      fileKey: typeof parsed.fileKey === 'string' ? parsed.fileKey : '',
      followSlide: parsed.followSlide !== false,
      clearedForFileKey: typeof parsed.clearedForFileKey === 'string' ? parsed.clearedForFileKey : undefined,
      planVersion: typeof parsed.planVersion === 'number' ? parsed.planVersion : undefined,
      fontScale: typeof parsed.fontScale === 'number' ? Math.min(1.5, Math.max(0.85, parsed.fontScale)) : 1,
    };
  } catch {
    return fallback;
  }
}

/**
 * Teacher-only Lecture Cue panel.
 *
 * Recording safety: this panel is plain DOM rendered OUTSIDE the
 * recordingCropRef slide container. "This Tab (slide only)" recording
 * composites only the PDF/annotation <canvas> elements inside that
 * container (see lib/slideCapture.ts), so this panel cannot appear in
 * that video. Window / Entire Screen recording captures everything
 * visible, so the panel shows an honest warning for those sources.
 */
export const LectureCuePanel: React.FC<LectureCuePanelProps> = ({
  code,
  pdf,
  fileKey,
  fileName,
  currentPage,
  presentMode,
  presentControlsHidden,
  recordSource,
}) => {
  const [state, setState] = useState<StoredCue>(() => loadStored(code));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [generating, setGenerating] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [generationError, setGenerationError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  // A manual plan exists and a (new) PPT opened: ask before replacing it.
  const [pendingReplaceKey, setPendingReplaceKey] = useState('');
  const [confirmedReplaceKey, setConfirmedReplaceKey] = useState('');
  const panelRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [rehearsing, setRehearsing] = useState(false);
  const generatingForRef = useRef<string>('');
  const stateRef = useRef(state);
  stateRef.current = state;

  const { points, open, source, followSlide } = state;
  const index = Math.min(Math.max(state.index, 0), Math.max(points.length - 1, 0));

  // Persist plan + position per room so a refresh never loses it.
  useEffect(() => {
    try {
      localStorage.setItem(storageKey(code), JSON.stringify(state));
    } catch {
      /* storage full/blocked — panel still works for this session */
    }
  }, [code, state]);

  const goTo = useCallback(
    (next: number) => {
      setState((s) => ({
        ...s,
        index: Math.min(Math.max(next, 0), Math.max(s.points.length - 1, 0)),
      }));
    },
    []
  );

  // Auto-generate a plan when a new PPT/PDF opens in the room.
  // pdf/fileKey arrive only when the loaded pdf matches the room file
  // version (see LaptopRoom), so a replace-file can never generate a
  // plan from the previous deck and lock it in under the new fileKey.
  useEffect(() => {
    if (!pdf || !fileKey) {
      setGenerating(false);
      generatingForRef.current = '';
      return;
    }
    const current = stateRef.current;
    if (current.fileKey === fileKey && current.points.length > 0) {
      // Old-format auto plan: regenerate as story script. Manual/AI plans stay.
      if (!((current.source === 'auto' || current.source === 'ai') && current.planVersion !== 3)) return;
    }
    if (current.clearedForFileKey === fileKey) return; // Sir cleared it on purpose
    if (generatingForRef.current === fileKey) return;
    // Never silently overwrite Sir's own manual plan (e.g. written
    // before opening the PPT): keep it and ask first.
    if (current.source === 'manual' && current.points.length > 0 && confirmedReplaceKey !== fileKey) {
      setPendingReplaceKey(fileKey);
      setState((st) => ({ ...st, open: true }));
      return;
    }
    generatingForRef.current = fileKey;
    let cancelled = false;
    setGenerating(true);
    setGenerationError(false);
    // Drop the previous deck's plan now so stale points are never
    // shown as if they belonged to this file.
    setState((st) => ({ ...st, open: true, points: [], index: 0, source: 'none' }));
    (async () => {
      try {
        const slides = await extractSlideTexts(pdf);
        // Pro lecture plan: real AI first when the server has a key
        // configured (labelled AI only then); any AI failure or no key
        // falls back to the deterministic pro plan from PPT facts.
        let generated: string[] | null = null;
        let generatedSource: PlanSource = 'auto';
        try {
          generated = await requestAiLecturePlan(slides);
          if (generated) generatedSource = 'ai';
        } catch { generated = null; }
        if (!generated) { generated = buildProLecturePlan(slides); generatedSource = 'auto'; }
        if (!generated.length) throw new Error('Empty lecture plan');
        if (cancelled || generatingForRef.current !== fileKey) return;
        setPendingReplaceKey('');
        setState((st) => ({
          ...st,
          points: generated as string[],
          index: Math.min(Math.max(currentPage - 1, 0), Math.max((generated as string[]).length - 1, 0)),
          open: true,
          source: generatedSource,
          planVersion: 3,
          fileKey,
          clearedForFileKey: undefined,
        }));
      } catch {
        if (!cancelled) {
          // Clear stale points/source and do NOT record fileKey, so
          // retry (button or reopening the file) can generate again.
          generatingForRef.current = '';
          setGenerationError(true);
          setState((st) => ({
            ...st,
            open: true,
            points: [],
            index: 0,
            source: 'none',
            fileKey: '',
          }));
        }
      } finally {
        if (!cancelled) setGenerating(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // currentPage intentionally read once at generation time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, fileKey, retryNonce, confirmedReplaceKey]);

  // Keep the cue in step with the slide whenever followSlide is on,
  // including manual/edited plans and right after load/refresh/save
  // (points.length/source/currentPage changes re-run this sync).
  useEffect(() => {
    if (!followSlide || points.length === 0) return;
    goTo(currentPage - 1);
  }, [currentPage, followSlide, source, points.length, goTo]);

  // Keyboard: never hijack slide keys.
  // - followSlide on (AI/auto plan): Arrow/Space belong to the slide;
  //   the cue follows via the effect above. No listener at all.
  // - Otherwise Arrow/Space move the cue ONLY while focus is inside
  //   the panel itself (not on a button/input/select/checkbox/
  //   contentEditable), and never with Ctrl/Alt/Meta/Shift modifiers.
  const presentHidden = presentMode && presentControlsHidden;
  useEffect(() => {
    if (!open || editing || points.length === 0 || presentHidden) return;
    if (followSlide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (!target || !panelRef.current?.contains(target)) return;
      if (
        target.closest(
          'input, textarea, select, button, a, [contenteditable="true"], [contenteditable=""]'
        )
      ) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        goTo(index + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        goTo(index - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, editing, points.length, index, goTo, followSlide, source, presentHidden]);

  // Rehearsal auto-scroll at calm teaching pace (~130 wpm). Panel DOM
  // only, outside recording crop, so recording exclusion is unchanged.
  useEffect(() => {
    if (!rehearsing) return;
    const el = scrollRef.current; if (!el) return;
    const id = window.setInterval(() => {
      el.scrollTop += 1;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) setRehearsing(false);
    }, 90);
    return () => window.clearInterval(id);
  }, [rehearsing, index]);

  const fontScale = state.fontScale ?? 1;
  const renderScript = (text: string) =>
    text.split('\n').map((line, li) => {
      const isCue = line.trim().startsWith('[');
      const parts = line.split(/\*\*(.+?)\*\*/g);
      return (
        <div key={li} className={isCue ? 'opacity-60 italic' : undefined}>
          {parts.map((part, pi) => pi % 2 === 1
            ? <strong key={pi} className="rounded bg-amber-200/70 px-1 text-slate-900">{part}</strong>
            : <React.Fragment key={pi}>{part}</React.Fragment>)}
        </div>
      );
    });

  const sourceLabel = useMemo(() => {
    if (generating) return 'Plan ban raha hai…';
    if (source === 'ai') return 'AI Pro Lecture Plan — PPT facts se, aap edit kar sakte hain';
    if (source === 'auto') return 'Pro Lecture Plan — PPT se kahani script, word by word boliye';
    if (source === 'manual') return 'Aapka apna plan';
    return 'Class se pehle plan yahan likhiye';
  }, [generating, source]);

  const startEditing = () => {
    setDraft(points.join('\n---\n'));
    setEditing(true);
    setConfirmClear(false);
  };

  const saveDraft = () => {
    const parsed = parsePlanText(draft);
    setState((s) => ({
      ...s,
      points: parsed,
      // Stay on the current slide's cue after editing, not point 1.
      index: s.followSlide
        ? Math.min(Math.max(currentPage - 1, 0), Math.max(parsed.length - 1, 0))
        : Math.min(s.index, Math.max(parsed.length - 1, 0)),
      source: parsed.length ? 'manual' : 'none',
      fileKey: fileKey || s.fileKey,
      clearedForFileKey: parsed.length ? undefined : fileKey || s.clearedForFileKey,
    }));
    setPendingReplaceKey('');
    setEditing(false);
  };

  const clearPlan = () => {
    setState((s) => ({
      ...s,
      points: [],
      index: 0,
      source: 'none',
      clearedForFileKey: fileKey || s.fileKey,
    }));
    setPendingReplaceKey('');
    setConfirmClear(false);
    setEditing(false);
  };

  // Present-mode Hide hides everything, pill included.
  if (presentHidden) return null;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setState((s) => ({ ...s, open: true }))}
        className="fixed right-3 bottom-20 z-40 inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full bg-[#7E03FC] px-4 py-3 text-sm font-bold text-white shadow-lg shadow-[#7E03FC]/30 transition hover:bg-[#6902D4]"
        aria-label="Lecture plan kholiye"
        title="Lecture plan — sirf aapko dikhega"
      >
        <ListChecks className="h-5 w-5" />
        Lecture Plan
        {points.length > 0 && (
          <span className="rounded-full bg-white/25 px-2 py-0.5 text-xs tabular-nums">
            {index + 1}/{points.length}
          </span>
        )}
      </button>
    );
  }

  return (
    <aside
      ref={panelRef}
      tabIndex={0}
      aria-label="Lecture cue plan, sirf teacher ke liye"
      className={`fixed right-3 z-40 flex w-[min(420px,calc(100vw-24px))] flex-col overflow-hidden rounded-3xl shadow-2xl ring-1 outline-none focus:ring-2 focus:ring-[#7E03FC] ${
        presentMode
          ? 'top-16 bottom-20 bg-slate-900/95 text-white ring-white/20 backdrop-blur-md'
          : 'top-[148px] bottom-[76px] bg-white text-slate-900 ring-slate-200'
      }`}
    >
      <div className="flex items-start gap-2 px-4 pt-4 pb-2">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-base font-bold">
            <ListChecks className="h-5 w-5 shrink-0 text-[#7E03FC]" />
            Lecture Plan
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
              Sirf aapko dikhega
            </span>
          </h3>
          <p className={`mt-1 text-xs leading-snug ${presentMode ? 'text-white/70' : 'text-slate-500'}`}>
            {sourceLabel}
            {fileName ? ` • ${fileName}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setState((s) => ({ ...s, open: false }))}
          className={`flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full transition ${
            presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
          }`}
          aria-label="Lecture plan chhupaiye"
          title="Chhupaiye (Hide)"
        >
          <ChevronDown className="h-5 w-5" />
        </button>
      </div>

      {recordSource !== 'tab' && (
        <p className="mx-4 mb-2 rounded-2xl bg-amber-100 px-3 py-2 text-xs leading-snug font-semibold text-amber-900">
          Dhyaan dijiye: {recordSource === 'window' ? 'Window' : 'Entire Screen'} recording mein ye
          plan video mein dikhega. Video mein plan na aaye, iske liye recording mein
          “This Tab (slide only)” chunein.
        </p>
      )}

      {pendingReplaceKey && pendingReplaceKey === fileKey && !generating && confirmedReplaceKey !== fileKey && (
        <div className="mx-4 mb-2 rounded-2xl bg-violet-100 px-3 py-3 text-xs leading-snug font-semibold text-violet-950">
          <p>
            Aapka apna plan pehle se hai. PPT khul gaya hai — kya usse naya plan
            banayein, ya apna plan hi rakhein? Apna plan bina poochhe nahi badlega.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmedReplaceKey(fileKey)}
              className="min-h-11 flex-1 cursor-pointer rounded-xl bg-[#7E03FC] px-3 text-xs font-bold text-white"
            >
              PPT Se Naya Plan Banaiye
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingReplaceKey('');
                setState((st) => ({ ...st, fileKey }));
              }}
              className="min-h-11 flex-1 cursor-pointer rounded-xl bg-white px-3 text-xs font-bold text-slate-900 ring-1 ring-violet-300"
            >
              Apna Plan Rakhein
            </button>
          </div>
        </div>
      )}

      {generationError && !generating && (
        <div className="mx-4 mb-2 rounded-2xl bg-red-100 px-3 py-3 text-xs leading-snug font-semibold text-red-950">
          <p>Plan nahi ban paya. Koi purana plan nahi dikhaya ja raha hai.</p>
          {pdf && fileKey && (
            <button
              type="button"
              onClick={() => {
                setGenerationError(false);
                setRetryNonce((n) => n + 1);
              }}
              className="mt-2 min-h-11 w-full cursor-pointer rounded-xl bg-red-600 px-3 text-xs font-bold text-white"
            >
              Dobara Plan Banaiye (Retry)
            </button>
          )}
        </div>
      )}

      {pdf && pdf.numPages > LECTURE_PLAN_MAX_SLIDES && (
        <p className="mx-4 mb-2 rounded-2xl bg-amber-100 px-3 py-2 text-xs leading-snug font-semibold text-amber-900">
          Is PPT mein {pdf.numPages} slides hain. Lecture plan pehli{' '}
          {LECTURE_PLAN_MAX_SLIDES} slides ka bana hai.
        </p>
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        {generating ? (
          <p className="flex items-center gap-2 py-8 text-sm font-semibold">
            <Sparkles className="h-5 w-5 animate-pulse text-[#7E03FC]" />
            Slides padh kar aapka lecture plan ban raha hai…
          </p>
        ) : editing ? (
          <div>
            <label htmlFor="lecture-cue-draft" className="text-xs font-bold">
              Har slide ka script likhiye, slides ke beech mein --- wali line rakhein
            </label>
            <textarea
              id="lecture-cue-draft"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={12}
              autoFocus
              placeholder={'Pehle topic bataiye\nPhir pehla point example ke saath samjhaiye\nStudents se ek sawaal poochhiye'}
              className={`mt-2 w-full resize-y rounded-2xl border px-3 py-3 text-sm leading-relaxed outline-none focus:border-[#7E03FC] ${
                presentMode
                  ? 'border-white/25 bg-white/10 text-white placeholder:text-white/40'
                  : 'border-slate-300 bg-white text-slate-900 placeholder:text-slate-400'
              }`}
            />
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={saveDraft}
                className="min-h-12 flex-1 cursor-pointer rounded-2xl bg-[#7E03FC] px-4 text-sm font-bold text-white transition hover:bg-[#6902D4]"
              >
                Plan Save Kijiye
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className={`min-h-12 cursor-pointer rounded-2xl px-4 text-sm font-bold transition ${
                  presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
                }`}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : points.length === 0 ? (
          <div className="py-4">
            <p className={`text-sm leading-relaxed ${presentMode ? 'text-white/80' : 'text-slate-600'}`}>
              PPT/PDF khulte hi plan apne aap ban jayega. Ya class se pehle apna plan yahan
              likh dijiye — ek line mein ek point. Lecture ke time sirf Next dabaiye.
            </p>
            <button
              type="button"
              onClick={startEditing}
              className="mt-4 min-h-12 w-full cursor-pointer rounded-2xl bg-[#7E03FC] px-4 text-sm font-bold text-white transition hover:bg-[#6902D4]"
            >
              Apna Plan Likhiye
            </button>
          </div>
        ) : (
          <div aria-live="polite">
            <p className={`text-xs font-bold tracking-wide uppercase ${presentMode ? 'text-white/60' : 'text-slate-400'}`}>
              Ab ye boliye • Point {index + 1} / {points.length}
            </p>
            <p className="mt-1 text-xs font-bold text-violet-600">⏱️ Is slide ka bolne ka time: {formatSpeakingTime(estimateSpeakingSeconds(points[index]))} • Poora plan: {formatSpeakingTime(points.reduce((a, pt) => a + estimateSpeakingSeconds(pt), 0))}</p>
            <div className="mt-2 font-bold break-words" style={{ fontSize: `${Math.round((points[index].length > 220 ? 20 : 24) * fontScale)}px`, lineHeight: 1.6 }}>{renderScript(points[index])}</div>

            {points[index + 1] && (
              <div className={`mt-4 rounded-2xl px-3 py-3 ${presentMode ? 'bg-white/10' : 'bg-violet-50'}`}>
                <p className={`text-[11px] font-bold tracking-wide uppercase ${presentMode ? 'text-white/60' : 'text-violet-500'}`}>
                  Iske baad
                </p>
                <p className="mt-1 line-clamp-4 text-sm leading-relaxed font-semibold break-words whitespace-pre-line">{points[index + 1].replace(/\*\*/g, '')}</p>
              </div>
            )}
            {points[index + 2] && (
              <div className={`mt-2 rounded-2xl px-3 py-3 ${presentMode ? 'bg-white/5' : 'bg-slate-50'}`}>
                <p className={`text-[11px] font-bold tracking-wide uppercase ${presentMode ? 'text-white/50' : 'text-slate-400'}`}>
                  Phir
                </p>
                <p className={`mt-1 line-clamp-3 text-sm leading-relaxed break-words whitespace-pre-line ${presentMode ? 'text-white/80' : 'text-slate-600'}`}>
                  {points[index + 2].replace(/\*\*/g, '')}
                </p>
              </div>
            )}
            {!points[index + 1] && (
              <p className={`mt-4 rounded-2xl px-3 py-3 text-sm font-semibold ${presentMode ? 'bg-emerald-500/20 text-emerald-200' : 'bg-emerald-50 text-emerald-800'}`}>
                Ye aakhri point hai. Students ke sawaal lijiye.
              </p>
            )}

            <div
              className={`mt-4 h-2 overflow-hidden rounded-full ${presentMode ? 'bg-white/15' : 'bg-slate-200'}`}
              role="progressbar"
              aria-valuenow={index + 1}
              aria-valuemin={1}
              aria-valuemax={points.length}
              aria-label="Lecture plan progress"
            >
              <div
                className="h-full rounded-full bg-[#7E03FC] transition-all"
                style={{ width: `${((index + 1) / points.length) * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {!editing && points.length > 0 && (
        <div className={`border-t px-4 py-3 ${presentMode ? 'border-white/15' : 'border-slate-200'}`}>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => goTo(index - 1)}
              disabled={index <= 0}
              className={`flex min-h-14 flex-1 cursor-pointer items-center justify-center gap-1 rounded-2xl text-base font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
              }`}
              aria-label="Pichhla point"
            >
              <ChevronLeft className="h-6 w-6" /> Back
            </button>
            <button
              type="button"
              onClick={() => goTo(index + 1)}
              disabled={index >= points.length - 1}
              className="flex min-h-14 flex-[1.4] cursor-pointer items-center justify-center gap-1 rounded-2xl bg-[#7E03FC] text-base font-bold text-white transition hover:bg-[#6902D4] disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Agla point"
            >
              Next <ChevronRight className="h-6 w-6" />
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={startEditing}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-bold transition ${
                presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
              }`}
            >
              <Pencil className="h-4 w-4" /> Plan Edit
            </button>
            <button type="button" aria-label="Font chhota" onClick={() => setState((st) => ({ ...st, fontScale: Math.max(0.85, (st.fontScale ?? 1) - 0.1) }))} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full px-3 text-xs font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>A−</button>
            <button type="button" aria-label="Font bada" onClick={() => setState((st) => ({ ...st, fontScale: Math.min(1.5, (st.fontScale ?? 1) + 0.1) }))} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full px-3 text-sm font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>A+</button>
            <button type="button" aria-label="Rehearsal auto scroll" onClick={() => setRehearsing((r) => !r)} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full px-3 text-xs font-bold ${rehearsing ? 'bg-emerald-600 text-white' : presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>{rehearsing ? '⏸ Rehearsal Roko' : '▶ Rehearsal'}</button>
            {(
              <label className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-3 text-xs font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>
                <input
                  type="checkbox"
                  checked={followSlide}
                  onChange={(e) => setState((s) => ({ ...s, followSlide: e.target.checked }))}
                  className="h-4 w-4 accent-[#7E03FC]"
                />
                Slide ke saath chale
              </label>
            )}
            {confirmClear ? (
              <>
                <button
                  type="button"
                  onClick={clearPlan}
                  className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full bg-red-600 px-3 text-xs font-bold text-white"
                >
                  <Trash2 className="h-4 w-4" /> Haan, Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className={`inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-full px-3 text-xs font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}
                >
                  <X className="h-4 w-4" /> Nahi
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-bold transition ${
                  presentMode ? 'bg-white/10 hover:bg-red-500/40' : 'bg-slate-100 hover:bg-red-50 hover:text-red-700'
                }`}
              >
                <Trash2 className="h-4 w-4" /> Clear
              </button>
            )}
          </div>
          <p className={`mt-2 text-[11px] leading-snug ${presentMode ? 'text-white/55' : 'text-slate-400'}`}>
            {followSlide
              ? 'Arrow / Space se slide badlegi, plan apne aap slide ke saath chalega.'
              : 'Panel par click karke Arrow / Space dabaiye to point badlega. Panel ke bahar ye keys slide badalti hain.'}
          </p>
        </div>
      )}
    </aside>
  );
};
