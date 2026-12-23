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
  buildClassroomScript,
  assembleClassroomParts,
  estimateSpeakingSeconds,
  requestAiSlide,
  lectureChapterTitle,
  extractSlideTexts,
  LECTURE_PLAN_MAX_SLIDES,
  parsePlanText,
  normalizeScriptSections,
  sanitizeCueText,
  type LectureLanguage,
} from '../lib/lecturePlan';
import { runLectureAiEngine } from '../lib/lectureAiEngine';

type PlanSource = 'ai' | 'mixed' | 'auto' | 'manual' | 'none';
/** Bump to regenerate stored auto/AI points. Landed aiPoints are
 * NEVER cleared by a bump — they seed the new plan (cache reset
 * issue: every bump wiped aiCount back to 0). */
const PLAN_VERSION = 17;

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
  /** Script language: Hinglish (default, Sir) or English only. */
  language?: LectureLanguage;
  /** Language the stored auto/AI points were generated in. */
  planLanguage?: LectureLanguage;
  aiCount?: number;
  /** Raw AI point per slide (null = not landed yet): accumulation
   * across opens so aiCount never resets (live v2.32: 4/27). */
  aiPoints?: (string | null)[];
}

interface LectureCuePanelProps {
  code: string;
  pdf: PDFDocProxy | null;
  /** Changes whenever a new PPT/PDF is opened in this room. */
  fileKey: string;
  fileName: string | null;
  currentPage: number;
  presentMode: boolean;
  sidePanelOpen?: boolean;
  /** Present-mode Hide: panel and pill must disappear completely. */
  presentControlsHidden: boolean;
  recordSource: 'tab' | 'window' | 'screen';
}

const storageKey = (code: string) => `teachboard-lecture-cue:${code}`;
const fmtShortTime = (sec: number) => sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;

function loadStored(code: string): StoredCue {
  const fallback: StoredCue = {
    points: [],
    index: 0,
    open: false,
    source: 'none',
    fileKey: '',
    followSlide: true,
    fontScale: 1,
    language: 'hinglish',
  };
  try {
    const raw = localStorage.getItem(storageKey(code));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<StoredCue>;
    const staleAuto = (parsed.source === 'auto' || parsed.source === 'ai' || parsed.source === 'mixed') && parsed.planVersion !== PLAN_VERSION;
    return {
      // Strip any box/garble characters saved by an older build.
      points: staleAuto ? [] : Array.isArray(parsed.points)
        ? parsed.points
            .filter((p) => typeof p === 'string')
            .map((p) => p.replace(/\s*=?\s*\(\d{3,4}\)/g, '').split('\n').map(sanitizeCueText).filter(Boolean).join('\n'))
            .filter(Boolean)
        : [],
      index: typeof parsed.index === 'number' ? parsed.index : 0,
      open: Boolean(parsed.open),
      source: staleAuto ? 'none' : parsed.source === 'ai' || parsed.source === 'mixed' || parsed.source === 'auto' || parsed.source === 'manual' ? parsed.source : 'none',
      fileKey: typeof parsed.fileKey === 'string' ? parsed.fileKey : '',
      followSlide: parsed.followSlide !== false,
      clearedForFileKey: typeof parsed.clearedForFileKey === 'string' ? parsed.clearedForFileKey : undefined,
      planVersion: typeof parsed.planVersion === 'number' ? parsed.planVersion : undefined,
      fontScale: typeof parsed.fontScale === 'number' ? Math.min(1.5, Math.max(0.85, parsed.fontScale)) : 1,
      language: parsed.language === 'english' ? 'english' : 'hinglish',
      planLanguage: parsed.planLanguage === 'english' || parsed.planLanguage === 'hinglish' ? parsed.planLanguage : undefined,
      aiCount: typeof parsed.aiCount === 'number' ? parsed.aiCount : undefined,
      // Preserve landed AI pages across PLAN_VERSION bumps: points
      // regenerate (Smart format may change), aiPoints seed them.
      aiPoints: !Array.isArray(parsed.aiPoints) ? undefined : parsed.aiPoints.map((p) => (typeof p === 'string' && p ? p : null)),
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
  sidePanelOpen,
  presentControlsHidden,
  recordSource,
}) => {
  const [state, setState] = useState<StoredCue>(() => loadStored(code));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [generating, setGenerating] = useState(false);
  const [aiProgress, setAiProgress] = useState<{ done: number; total: number } | null>(null);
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
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;

  const { points, open, source, followSlide } = state;
  const language: LectureLanguage = state.language === 'english' ? 'english' : 'hinglish';
  const en = language === 'english';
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
      // Old-format auto plan, or language toggle changed: regenerate
      // auto/AI plans in the chosen language. Manual plans never
      // regenerate — the toggle then applies to the next PPT.
      const lang = current.language === 'english' ? 'english' : 'hinglish';
      // Cache reuse: a COMPLETE AI plan is reused as-is. An incomplete
      // mixed/auto plan (live v2.31: 7/27) regenerates on open — server
      // per-slide cache returns landed pages instantly, only missing
      // pages are generated (paced), so aiCount fills in over opens.
      const incomplete = current.source === 'auto' ||
        (current.source === 'mixed' && (current.aiCount ?? 0) < current.points.length);
      if (!((current.source === 'auto' || current.source === 'ai' || current.source === 'mixed') && (current.planVersion !== PLAN_VERSION || (current.planLanguage ?? 'hinglish') !== lang || incomplete))) return;
    }
    if (current.clearedForFileKey === fileKey) return; // Sir cleared it on purpose
    const genKey = `${fileKey}:${language}`;
    if (generatingForRef.current === genKey) return;
    // Never silently overwrite Sir's own manual plan (e.g. written
    // before opening the PPT): keep it and ask first.
    if (current.source === 'manual' && current.points.length > 0 && confirmedReplaceKey !== fileKey) {
      setPendingReplaceKey(fileKey);
      setState((st) => ({ ...st, open: true }));
      return;
    }
    generatingForRef.current = genKey;
    let cancelled = false;
    setGenerating(true);
    setGenerationError(false);
    // Drop the previous deck's plan now so stale points are never
    // shown as if they belonged to this file.
    // Keep same-deck points visible while incomplete plan fills in;
    // only a different deck's plan is dropped immediately.
    if (current.fileKey !== fileKey) {
      setState((st) => ({ ...st, open: true, points: [], index: 0, source: 'none' }));
    } else {
      setState((st) => ({ ...st, open: true }));
    }
    (async () => {
      try {
        const slides = await extractSlideTexts(pdf);
        // Smart Plan immediately (usable in seconds), then AI points
        // swap in progressively as server batches land. Partial AI is
        // kept and labelled honestly; never an all-or-nothing wait.
        const smartScript = buildClassroomScript(slides, language, fileName);
        const smart = smartScript.points;
        if (!smart.length) throw new Error('Empty lecture plan');
        if (cancelled || generatingForRef.current !== genKey) return;
        setPendingReplaceKey('');
        // Seed from previously landed AI pages (same deck+language):
        // progress/aiCount start from there, never reset to 0.
        // Seed regardless of planVersion: a version bump must not
        // clear landed AI pages (same deck + language only).
        const seedAi = (current.fileKey === fileKey && (current.planLanguage ?? 'hinglish') === language)
          ? (current.aiPoints || []) : [];
        const progressAiSeed = new Map<number, string>();
        seedAi.forEach((pt, i) => { if (pt && i < smartScript.segments.length) { smartScript.segments[i] = pt; progressAiSeed.set(i, pt); } });
        const seededPoints = progressAiSeed.size
          ? assembleClassroomParts(smartScript.segments, slides, language, fileName).points : smart;
        setAiProgress({ done: progressAiSeed.size, total: slides.length });
        setState((st) => ({
          ...st,
          points: seededPoints,
          index: Math.min(Math.max(currentPage - 1, 0), Math.max(smart.length - 1, 0)),
          open: true,
          source: progressAiSeed.size ? 'mixed' : 'auto',
          aiCount: progressAiSeed.size,
          aiPoints: slides.map((_, i) => progressAiSeed.get(i) || null),
          planVersion: PLAN_VERSION,
          planLanguage: language,
          fileKey,
          clearedForFileKey: undefined,
        }));
        // Per-slide background engine (Shiv): not whole PPT at once.
        // Current slide first, next slides prefetched one by one in
        // background, landed pages cached in aiPoints. Panel already
        // instant with Smart; AI swaps in per slide as it lands.
        const progressAi = new Map<number, string>(progressAiSeed);
        const title = lectureChapterTitle(slides, fileName);
        const engine = await runLectureAiEngine({
          total: slides.length,
          existingPoints: slides.map((_, i) => progressAiSeed.get(i) || null),
          getCurrentIndex: () => Math.min(Math.max(currentPageRef.current - 1, 0), slides.length - 1),
          fetchSlide: (i) => requestAiSlide(slides[i], language, { fileName, title }),
          isCancelled: () => cancelled || generatingForRef.current !== genKey,
          concurrency: 2,
          onPoint: (i, point, done, total) => {
            if (cancelled || generatingForRef.current !== genKey) return;
            smartScript.segments[i] = point;
            progressAi.set(i, point);
            setAiProgress({ done, total });
            const merged = assembleClassroomParts(smartScript.segments, slides, language, fileName).points;
            setState((st) => {
              if (st.fileKey !== fileKey || st.planLanguage !== language) return st;
              return { ...st, points: merged, source: done >= total ? 'ai' : 'mixed', aiCount: done, aiPoints: slides.map((_, k) => progressAi.get(k) || null) };
            });
          },
        });
        if (cancelled || generatingForRef.current !== genKey) return;
        setAiProgress(null);
        if (engine.aiCount > 0) {
          setState((st) => ({
            ...st,
            source: engine.aiCount >= slides.length ? 'ai' : 'mixed',
            aiCount: engine.aiCount,
            aiPoints: engine.points,
            planVersion: PLAN_VERSION,
            planLanguage: language,
            fileKey,
          }));
        }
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
        if (!cancelled) { setGenerating(false); setAiProgress(null); }
      }
    })();
    return () => {
      cancelled = true;
    };
    // currentPage intentionally read once at generation time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, fileKey, retryNonce, confirmedReplaceKey, language]);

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
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const bold = (line: string) =>
    line.split(/\*\*(.+?)\*\*/g).map((part, pi) =>
      pi % 2 === 1
        ? <strong key={pi} className="rounded bg-amber-200/80 px-1 text-slate-900">{part}</strong>
        : <React.Fragment key={pi}>{part}</React.Fragment>);
  // Structured interactive cards (Shiv, 23 Dec): not a wall of plain
  // text — Teacher says highlighted, Students chip, Board work card,
  // styled table, Teacher asks with tap-to-reveal Expected answer,
  // Memory trick card, Exam alert warning card.
  const renderScript = (text: string) => {
    const lines = normalizeScriptSections(text).split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;
    const dark = presentMode;
    while (i < lines.length) {
      const line = lines[i].trim();
      const key = `${index}:${i}`;
      if (!line) { i += 1; continue; }
      if (/^TEACHER'S CLASSROOM SCRIPT/i.test(line) || /^Chapter:/i.test(line)) {
        const chapter = /^Chapter:/i.test(line) ? line.replace(/^Chapter:\s*/i, '') : (lines[i + 1]?.replace(/^Chapter:\s*/i, '') || '');
        out.push(
          <div key={key} className="mb-2 rounded-2xl bg-[#7E03FC] px-3.5 py-3 text-white shadow-md shadow-[#7E03FC]/30">
            <p className="text-[10px] font-black tracking-[0.14em] uppercase opacity-80">Teacher&apos;s Classroom Script</p>
            {chapter && <p className="mt-0.5 text-lg leading-snug font-black capitalize">{chapter}</p>}
          </div>);
        i += /^Chapter:/i.test(line) ? 1 : 2;
        continue;
      }
      if (/^PART \d+/i.test(line)) {
        out.push(<p key={key} className={`mt-1 mb-2 inline-block rounded-full px-2.5 py-1 text-[11px] font-black tracking-wide uppercase ${dark ? 'bg-white/15 text-white' : 'bg-violet-100 text-violet-800'}`}>{line}</p>);
        i += 1; continue;
      }
      if (/^Teacher says:/i.test(line)) {
        const body = line.replace(/^Teacher says:\s*/i, '').replace(/^"|"$/g, '');
        out.push(
          <div key={key} className={`mb-2 rounded-2xl border-l-4 border-[#7E03FC] px-3.5 py-3 ${dark ? 'bg-white/10' : 'bg-violet-50'}`}>
            <p className="mb-1 text-[10px] font-black tracking-[0.14em] text-[#7E03FC] uppercase">🎤 Teacher says — boliye</p>
            <p className="leading-relaxed font-semibold" style={{ fontSize: `${Math.round(17 * fontScale)}px` }}>{bold(body)}</p>
          </div>);
        i += 1; continue;
      }
      if (/^Students response:/i.test(line)) {
        out.push(<p key={key} className={`mb-2 inline-block rounded-full px-3 py-1.5 text-sm font-bold ${dark ? 'bg-emerald-500/25 text-emerald-200' : 'bg-emerald-100 text-emerald-900'}`}>🙋 {line.replace(/^Students response:\s*/i, '')}</p>);
        i += 1; continue;
      }
      if (/^Important facts \(Board work\):/i.test(line) || /^Table \(Board work\):/i.test(line)) {
        const isTable = /^Table/i.test(line);
        const items: string[] = [];
        i += 1;
        while (i < lines.length && (/^[•\-*]/.test(lines[i].trim()) || /^\|/.test(lines[i].trim()))) { items.push(lines[i].trim()); i += 1; }
        const rows = items.filter((r) => r.startsWith('|') && !/^\|[\s|:-]+\|$/.test(r)).map((r) => r.split('|').map((c) => c.trim()).filter(Boolean));
        out.push(
          <div key={key} className={`mb-2 rounded-2xl px-3.5 py-3 ${dark ? 'bg-slate-800 ring-1 ring-white/15' : 'bg-slate-900 text-white shadow-md'}`}>
            <p className="mb-1.5 text-[10px] font-black tracking-[0.14em] text-amber-300 uppercase">✍️ Board work</p>
            {isTable && rows.length ? (
              <table className="w-full text-left text-sm">
                <tbody>{rows.map((r, ri) => (
                  <tr key={ri} className={ri === 0 ? 'text-amber-200' : 'border-t border-white/15'}>
                    {r.map((c, ci) => ri === 0
                      ? <th key={ci} className="py-1 pr-2 font-black">{c}</th>
                      : <td key={ci} className="py-1 pr-2 font-semibold">{bold(c)}</td>)}
                  </tr>))}
                </tbody>
              </table>
            ) : (
              <ul className="space-y-1">{items.map((b, bi) => <li key={bi} className="flex gap-2 text-[15px] leading-snug font-semibold"><span className="text-amber-300">•</span><span>{bold(b.replace(/^[•\-*]\s*/, ''))}</span></li>)}</ul>
            )}
          </div>);
        continue;
      }
      if (/^Teacher asks:/i.test(line)) {
        out.push(
          <div key={key} className={`mb-1.5 rounded-2xl px-3.5 py-2.5 ring-1 ${dark ? 'bg-sky-500/15 ring-sky-400/30' : 'bg-sky-50 ring-sky-200'}`}>
            <p className="text-[10px] font-black tracking-[0.14em] text-sky-600 uppercase">❓ Teacher asks</p>
            <p className="mt-0.5 leading-snug font-bold" style={{ fontSize: `${Math.round(16 * fontScale)}px` }}>{bold(line.replace(/^Teacher asks:\s*/i, '').replace(/^"|"$/g, ''))}</p>
          </div>);
        i += 1; continue;
      }
      if (/^Expected answer:/i.test(line)) {
        const answer = line.replace(/^Expected answer:\s*/i, '');
        const shown = revealed.has(key);
        out.push(shown ? (
          <p key={key} className={`mb-2 rounded-2xl px-3.5 py-2.5 font-bold ${dark ? 'bg-emerald-500/20 text-emerald-200' : 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200'}`}>✅ {bold(answer)}</p>
        ) : (
          <button key={key} type="button" onClick={() => setRevealed((r) => new Set(r).add(key))}
            className="mb-2 min-h-10 w-full cursor-pointer rounded-2xl bg-emerald-600 px-3.5 py-2 text-sm font-black text-white transition hover:bg-emerald-500">
            👁 Expected answer dekhne ke liye tap kijiye
          </button>));
        i += 1; continue;
      }
      if (/^Memory trick:/i.test(line) || line.startsWith('🧠')) {
        out.push(<div key={key} className={`mb-2 rounded-2xl px-3.5 py-2.5 ${dark ? 'bg-amber-500/20 text-amber-100' : 'bg-amber-50 text-amber-950 ring-1 ring-amber-200'}`}><p className="text-[10px] font-black tracking-[0.14em] uppercase opacity-70">🧠 Memory trick</p><p className="mt-0.5 leading-snug font-bold">{bold(line.replace(/^Memory trick:\s*/i, '').replace(/^🧠\s*Memory hook:\s*/i, ''))}</p></div>);
        i += 1; continue;
      }
      if (/^Exam (alert|trap):/i.test(line) || line.startsWith('⚠️')) {
        out.push(<div key={key} className={`mb-2 rounded-2xl px-3.5 py-2.5 ${dark ? 'bg-red-500/20 text-red-100' : 'bg-red-50 text-red-950 ring-1 ring-red-200'}`}><p className="text-[10px] font-black tracking-[0.14em] uppercase opacity-70">⚠️ Exam alert</p><p className="mt-0.5 leading-snug font-bold">{bold(line.replace(/^Exam (alert|trap):\s*/i, '').replace(/^⚠️\s*Exam trap:\s*/i, ''))}</p></div>);
        i += 1; continue;
      }
      if (/^Final Revision/i.test(line)) {
        out.push(<p key={key} className="mt-3 mb-2 rounded-2xl bg-slate-900 px-3.5 py-2.5 text-center text-sm font-black tracking-wide text-amber-300 uppercase">⚡ {line.replace(/:$/, '')}</p>);
        i += 1; continue;
      }
      if (/^Closing statement:/i.test(line) || line.startsWith('🏁')) {
        out.push(<div key={key} className={`mb-2 rounded-2xl px-3.5 py-3 ${dark ? 'bg-emerald-500/20' : 'bg-emerald-600 text-white'}`}><p className="text-[10px] font-black tracking-[0.14em] uppercase opacity-80">🏁 Closing</p><p className="mt-0.5 leading-relaxed font-bold">{bold(line.replace(/^Closing statement:\s*/i, '').replace(/^"|"$/g, ''))}</p></div>);
        i += 1; continue;
      }
      if (/^Option [A-D]:/i.test(line)) {
        out.push(<p key={key} className={`mb-1 rounded-xl px-3 py-2 text-[15px] font-semibold ${dark ? 'bg-white/10' : 'bg-slate-100'}`}>{bold(line)}</p>);
        i += 1; continue;
      }
      if (line.startsWith('[')) {
        out.push(<p key={key} className="mb-1.5 text-sm italic opacity-60">{line}</p>);
        i += 1; continue;
      }
      out.push(<p key={key} className="mb-1.5 leading-relaxed font-semibold" style={{ fontSize: `${Math.round(16 * fontScale)}px` }}>{bold(line)}</p>);
      i += 1;
    }
    return out;
  };

  const scriptNode = useMemo(() => (points[index] ? renderScript(points[index]) : null), [points, index, presentMode, revealed, fontScale]);
  const sourceLabel = useMemo(() => {
    if (generating && aiProgress) return en ? `AI Pro building… ${aiProgress.done}/${aiProgress.total} slides (Smart Plan ready)` : `AI Pro ban raha hai… ${aiProgress.done}/${aiProgress.total} slides (Smart Plan ready hai)`;
    if (generating) return en ? 'Building your plan…' : 'Plan ban raha hai…';
    if (source === 'ai') return en ? 'AI Classroom Script • per PPT page' : 'AI Classroom Script • har PPT page ke hisab se';
    if (source === 'mixed') return en ? `AI + Smart Classroom Script • ${state.aiCount ?? ''}/${points.length} pages AI` : `AI + Smart Classroom Script • ${state.aiCount ?? ''}/${points.length} pages AI`;
    if (source === 'auto') return en ? 'Smart Classroom Script • per PPT page' : 'Smart Classroom Script • har PPT page ke hisab se';
    if (source === 'manual') return en ? 'Your own plan' : 'Aapka apna plan';
    return en ? 'Write your plan here before class' : 'Class se pehle plan yahan likhiye';
  }, [generating, source, en, aiProgress, state.aiCount, points.length]);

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
      className={`fixed z-40 flex w-[min(440px,calc(100vw-16px))] ${!presentMode && sidePanelOpen ? 'right-2 lg:right-[332px]' : 'right-2'} flex-col overflow-hidden rounded-2xl shadow-2xl ring-1 outline-none focus:ring-2 focus:ring-[#7E03FC] ${
        presentMode
          ? 'top-2 bottom-2 bg-slate-900/95 text-white ring-white/20 backdrop-blur-md'
          : 'top-[132px] bottom-2 bg-white text-slate-900 ring-slate-200'
      }`}
    >
      <div className="flex items-center gap-3 px-4 pt-3 pb-2">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-1.5 text-sm font-bold whitespace-nowrap">
            <ListChecks className="h-4 w-4 shrink-0 text-[#7E03FC]" />
            Lecture Plan
            <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
              {en ? 'Only you see this' : 'Sirf aapko dikhega'}
            </span>
          </h3>
          <p title={`${sourceLabel}${fileName ? ` • ${fileName}` : ''}`} className={`truncate text-[11px] leading-tight ${presentMode ? 'text-white/70' : 'text-slate-500'}`}>
            {sourceLabel}
            {fileName ? ` • ${fileName}` : ''}
          </p>
        </div>
        <div
          role="group"
          aria-label="Lecture plan language"
          className={`flex shrink-0 items-center rounded-full p-0.5 text-[11px] font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}
        >
          {(['english', 'hinglish'] as LectureLanguage[]).map((lang) => (
            <button
              key={lang}
              type="button"
              aria-pressed={language === lang}
              title={lang === 'english' ? 'English only script' : 'Hinglish script'}
              onClick={() => setState((s) => ({ ...s, language: lang }))}
              className={`min-h-7 cursor-pointer rounded-full px-2 transition ${
                language === lang ? 'bg-[#7E03FC] text-white' : presentMode ? 'text-white/70' : 'text-slate-500'
              }`}
            >
              {lang === 'english' ? 'EN' : 'Hinglish'}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setState((s) => ({ ...s, open: false }))}
          className={`flex min-h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition ${
            presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
          }`}
          aria-label="Lecture plan chhupaiye"
          title="Chhupaiye (Hide)"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>

      {generating && aiProgress && aiProgress.total > 0 && (
        <div className="mx-3 mb-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={aiProgress.done} aria-valuemin={0} aria-valuemax={aiProgress.total} aria-label="AI lecture plan progress">
          <div className="h-full rounded-full bg-[#7E03FC] transition-all" style={{ width: `${Math.round((aiProgress.done / aiProgress.total) * 100)}%` }} />
        </div>
      )}

      {recordSource !== 'tab' && (
        <p className="mx-3 mb-1.5 rounded-xl bg-amber-100 px-2.5 py-1.5 text-[11px] leading-snug font-semibold text-amber-900">
          Dhyaan dijiye: {recordSource === 'window' ? 'Window' : 'Entire Screen'} recording mein ye
          plan video mein dikhega. Video mein plan na aaye, iske liye recording mein
          “This Tab (slide only)” chunein.
        </p>
      )}

      {pendingReplaceKey && pendingReplaceKey === fileKey && !generating && confirmedReplaceKey !== fileKey && (
        <div className="mx-3 mb-1.5 rounded-xl bg-violet-100 px-2.5 py-2 text-[11px] leading-snug font-semibold text-violet-950">
          <p>
            Aapka apna plan pehle se hai. PPT khul gaya hai — kya usse naya plan
            banayein, ya apna plan hi rakhein? Apna plan bina poochhe nahi badlega.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmedReplaceKey(fileKey)}
              className="min-h-9 flex-1 cursor-pointer rounded-lg bg-[#7E03FC] px-3 text-xs font-bold text-white"
            >
              PPT Se Naya Plan Banaiye
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingReplaceKey('');
                setState((st) => ({ ...st, fileKey }));
              }}
              className="min-h-9 flex-1 cursor-pointer rounded-lg bg-white px-3 text-xs font-bold text-slate-900 ring-1 ring-violet-300"
            >
              Apna Plan Rakhein
            </button>
          </div>
        </div>
      )}

      {generationError && !generating && (
        <div className="mx-3 mb-1.5 rounded-xl bg-red-100 px-2.5 py-2 text-[11px] leading-snug font-semibold text-red-950">
          <p>Plan nahi ban paya. Koi purana plan nahi dikhaya ja raha hai.</p>
          {pdf && fileKey && (
            <button
              type="button"
              onClick={() => {
                setGenerationError(false);
                setRetryNonce((n) => n + 1);
              }}
              className="mt-2 min-h-9 w-full cursor-pointer rounded-lg bg-red-600 px-3 text-xs font-bold text-white"
            >
              Dobara Plan Banaiye (Retry)
            </button>
          )}
        </div>
      )}

      {pdf && pdf.numPages > LECTURE_PLAN_MAX_SLIDES && (
        <p className="mx-3 mb-1.5 rounded-xl bg-amber-100 px-2.5 py-1.5 text-[11px] leading-snug font-semibold text-amber-900">
          Is PPT mein {pdf.numPages} slides hain. Lecture plan pehli{' '}
          {LECTURE_PLAN_MAX_SLIDES} slides ka bana hai.
        </p>
      )}

      <div ref={scrollRef} data-testid="lecture-script-scroll" className="min-h-0 flex-1 scroll-smooth overflow-y-auto px-4 pb-3">
        {generating && points.length === 0 ? (
          <p className="flex items-center gap-2 py-4 text-sm font-semibold">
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
              rows={18}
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
                className="min-h-11 flex-1 cursor-pointer rounded-xl bg-[#7E03FC] px-4 text-sm font-bold text-white transition hover:bg-[#6902D4]"
              >
                Plan Save Kijiye
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className={`min-h-11 cursor-pointer rounded-xl px-4 text-sm font-bold transition ${
                  presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
                }`}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : points.length === 0 ? (
          <div className="py-2">
            <p className={`text-sm leading-relaxed ${presentMode ? 'text-white/80' : 'text-slate-600'}`}>
              PPT/PDF khulte hi plan apne aap ban jayega. Ya class se pehle apna plan yahan
              likh dijiye — ek line mein ek point. Lecture ke time sirf Next dabaiye.
            </p>
            <button
              type="button"
              onClick={startEditing}
              className="mt-3 min-h-11 w-full cursor-pointer rounded-xl bg-[#7E03FC] px-4 text-sm font-bold text-white transition hover:bg-[#6902D4]"
            >
              Apna Plan Likhiye
            </button>
          </div>
        ) : (
          <div aria-live="polite">
            <p title="Is slide ka bolne ka time aur poora plan time" className={`truncate text-[11px] font-bold tracking-wide uppercase ${presentMode ? 'text-white/60' : 'text-slate-400'}`}>
              {en ? 'Say this now' : 'Ab ye boliye'} • {index + 1}/{points.length} <span className="text-violet-600 normal-case">• ⏱ {fmtShortTime(estimateSpeakingSeconds(points[index]))} • {en ? 'total' : 'poora'} {fmtShortTime(points.reduce((a, pt) => a + estimateSpeakingSeconds(pt), 0))}</span>
            </p>
            <div data-testid="lecture-script" className="mt-2 break-words">{scriptNode}</div>

            {points[index + 1] && (
              <div className={`mt-3 rounded-xl px-2.5 py-2 ${presentMode ? 'bg-white/10' : 'bg-violet-50'}`}>
                <p className={`text-[11px] font-bold tracking-wide uppercase ${presentMode ? 'text-white/60' : 'text-violet-500'}`}>
                  {en ? 'Next up' : 'Iske baad'}
                </p>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed font-semibold break-words whitespace-pre-line">{points[index + 1].replace(/\*\*/g, '')}</p>
              </div>
            )}
            {points[index + 2] && (
              <div className={`mt-1.5 rounded-xl px-2.5 py-2 ${presentMode ? 'bg-white/5' : 'bg-slate-50'}`}>
                <p className={`text-[11px] font-bold tracking-wide uppercase ${presentMode ? 'text-white/50' : 'text-slate-400'}`}>
                  {en ? 'Then' : 'Phir'}
                </p>
                <p className={`mt-1 line-clamp-2 text-xs leading-relaxed break-words whitespace-pre-line ${presentMode ? 'text-white/80' : 'text-slate-600'}`}>
                  {points[index + 2].replace(/\*\*/g, '')}
                </p>
              </div>
            )}
            {!points[index + 1] && (
              <p className={`mt-3 rounded-xl px-2.5 py-2 text-sm font-semibold ${presentMode ? 'bg-emerald-500/20 text-emerald-200' : 'bg-emerald-50 text-emerald-800'}`}>
                {en ? 'This is the last point. Take students\' questions.' : 'Ye aakhri point hai. Students ke sawaal lijiye.'}
              </p>
            )}

            <div
              className={`mt-2.5 h-1 overflow-hidden rounded-full ${presentMode ? 'bg-white/15' : 'bg-slate-200'}`}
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
        <div className={`shrink-0 border-t px-3 py-2 ${presentMode ? 'border-white/15' : 'border-slate-200'}`}>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => goTo(index - 1)}
              disabled={index <= 0}
              className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1 rounded-xl text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
              }`}
              aria-label="Pichhla point"
            >
              <ChevronLeft className="h-5 w-5" /> Back
            </button>
            <button
              type="button"
              onClick={() => goTo(index + 1)}
              disabled={index >= points.length - 1}
              className="flex min-h-11 flex-[1.4] cursor-pointer items-center justify-center gap-1 rounded-xl bg-[#7E03FC] text-sm font-bold text-white transition hover:bg-[#6902D4] disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Agla point"
            >
              Next <ChevronRight className="h-5 w-5" />
            </button>
          </div>
          <div className="mt-1.5 flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={startEditing}
              className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-bold transition ${
                presentMode ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200'
              }`}
            >
              <Pencil className="h-3.5 w-3.5" /> Edit
            </button>
            <button type="button" aria-label="Font chhota" onClick={() => setState((st) => ({ ...st, fontScale: Math.max(0.85, (st.fontScale ?? 1) - 0.1) }))} className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center rounded-full px-2.5 text-[11px] font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>A−</button>
            <button type="button" aria-label="Font bada" onClick={() => setState((st) => ({ ...st, fontScale: Math.min(1.5, (st.fontScale ?? 1) + 0.1) }))} className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center rounded-full px-2.5 text-xs font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>A+</button>
            <button type="button" aria-label="Rehearsal auto scroll" title="Rehearsal auto-scroll" onClick={() => setRehearsing((r) => !r)} className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center rounded-full px-2.5 text-[11px] font-bold ${rehearsing ? 'bg-emerald-600 text-white' : presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>{rehearsing ? '⏸ Roko' : '▶ Practice'}</button>
            {(
              <label className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11px] font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}>
                <input
                  type="checkbox"
                  checked={followSlide}
                  onChange={(e) => setState((s) => ({ ...s, followSlide: e.target.checked }))}
                  className="h-4 w-4 accent-[#7E03FC]"
                />
                Slide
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
                  className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-bold ${presentMode ? 'bg-white/10' : 'bg-slate-100'}`}
                >
                  <X className="h-4 w-4" /> Nahi
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                aria-label="Clear plan"
                title="Plan clear kijiye"
                className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-bold transition ${
                  presentMode ? 'bg-white/10 hover:bg-red-500/40' : 'bg-slate-100 hover:bg-red-50 hover:text-red-700'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <p className={`mt-1 hidden truncate text-[10px] leading-tight [@media(min-height:840px)]:block ${presentMode ? 'text-white/55' : 'text-slate-400'}`}>
            {followSlide
              ? 'Arrow / Space se slide badlegi, plan apne aap slide ke saath chalega.'
              : 'Panel par click karke Arrow / Space dabaiye to point badlega. Panel ke bahar ye keys slide badalti hain.'}
          </p>
        </div>
      )}
    </aside>
  );
};
