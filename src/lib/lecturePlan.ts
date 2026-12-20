import type { PDFDocProxy } from './pdfRenderer';

export interface SlideText {
  page: number;
  lines: string[];
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Some GK PDFs render Hindi correctly on the slide but extract as
 * missing-glyph boxes / replacement chars (broken ToUnicode maps in
 * the embedded Devanagari font). Sir must never see box characters:
 * strip them, keep any clean English/numbers that remain readable,
 * and drop a line entirely when what is left is too little to trust.
 */
const BOX_CHARS = /[�□■▯▢▣▤▥▦▧▨▩▪▫⬛⬜☐☑\uE000-\uF8FF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const stripBoxes = (s: string) => clean(s.replace(BOX_CHARS, ' '));

/**
 * Fragmented Devanagari extraction (live v2.16.1 finding): boxes are
 * gone, but some Hindi lines extract as spaced single akshars, orphan
 * matras/signs, or broken syllables — e.g. "भ ा र त का इ ति हा स",
 * "प्रा ची न भा र त", "इतिहास मे ं". Sir must never see that. Clean
 * proper Hindi (normal words, normal spaces) must be preserved, so
 * common short Hindi words are exempt from the short-token counts.
 */
const DEVANAGARI = /[\u0900-\u097F]/;
// Dependent vowel signs / signs that can never start a real word.
const MATRA_START = /^[\u0900-\u0903\u093A\u093C\u0941-\u0948\u094D\u0951-\u0957\u0962\u0963]/;
// A token made only of signs/matras (no base letter) is always a fragment.
const SIGN_ONLY = /^[\u0900-\u0903\u093A\u093C\u093E-\u094D\u0951-\u0957\u0962\u0963]+$/;
const COMMON_SHORT_HINDI = new Set([
  'है', 'हैं', 'था', 'थी', 'थे', 'का', 'की', 'के', 'को', 'से', 'ने', 'पर', 'में', 'मे',
  'और', 'यह', 'वह', 'एक', 'दो', 'भी', 'ही', 'तो', 'ना', 'नहीं', 'क्या', 'कब', 'कहाँ',
  'कौन', 'कैसे', 'क्यों', 'अब', 'जब', 'तब', 'सब', 'हर', 'बाद', 'साथ', 'लिए', 'द्वारा',
]);

const bareToken = (t: string) => t.replace(/^[^\p{L}\p{N}\u0900-\u097F]+|[^\p{L}\p{N}\u0900-\u097F]+$/gu, '');

/** True when Devanagari (or any script) is spaced/fragmented extraction. */
export function isFragmentedText(s: string): boolean {
  const tokens = stripBoxes(s).split(' ').map(bareToken).filter(Boolean);
  if (tokens.length === 0) return false;

  // Run of spaced single characters in any script: "H I S T O R Y".
  let singleRun = 0;
  for (const t of tokens) {
    singleRun = [...t].length === 1 ? singleRun + 1 : 0;
    if (singleRun >= 4) return true;
  }

  const devTokens = tokens.filter((t) => DEVANAGARI.test(t));
  if (devTokens.length === 0) return false;

  const signOnly = devTokens.filter((t) => SIGN_ONLY.test(t)).length;
  const matraStart = devTokens.filter((t) => MATRA_START.test(t)).length;
  // Orphan matra/sign tokens never occur in clean Hindi.
  if (signOnly >= 1) return true;
  if (matraStart >= 2 || matraStart / devTokens.length > 0.2) return true;
  // Broken matra inside a token: doubled dependent vowel signs.
  if (devTokens.some((t) => /[\u093E-\u094C]{2,}/.test(t))) return true;

  // Single-syllable tokens (one grapheme cluster — मौ, र्य, सा, म्रा,
  // प्रा — not a common short word): clean Hindi has an occasional
  // one; extraction fragments are runs of them or most of the line.
  const graphemes = (t: string) =>
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? [...new Intl.Segmenter('hi', { granularity: 'grapheme' }).segment(t)].length
      : [...t].length;
  const isShortFragment = (t: string) =>
    DEVANAGARI.test(t) && graphemes(t) <= 1 && !COMMON_SHORT_HINDI.has(t);
  let shortRun = 0;
  let shortCount = 0;
  for (const t of tokens) {
    if (isShortFragment(t)) {
      shortRun += 1;
      shortCount += 1;
      if (shortRun >= 3) return true;
    } else {
      shortRun = 0;
    }
  }
  if (devTokens.length >= 4 && shortCount >= 3 && shortCount / devTokens.length >= 0.5) return true;
  // A word broken at a virama ("संस् कृ ति") plus other fragments.
  const viramaEnding = devTokens.filter((t) => t.endsWith('\u094D')).length;
  if (viramaEnding >= 2 || (viramaEnding >= 1 && shortCount >= 2)) return true;
  return false;
}

/**
 * Salvage only clean English/number phrases from a garbled line —
 * e.g. HISTORY, UNIT 1, Abhi SSC Academy, SSC + Railway GK GS.
 * Fragmented Devanagari is dropped, never salvaged.
 */
export function salvageCleanPhrases(s: string): string[] {
  const text = stripBoxes(s);
  const phrases = text.match(/[A-Za-z][A-Za-z0-9&+\-/]*(?:\s+(?:[A-Za-z][A-Za-z0-9&+\-/]*|\d+|\+|&))*/g) || [];
  return [...new Set(phrases.map(clean).filter((p) => p.length >= 3 && /[A-Za-z]{2,}/.test(p)))];
}

export function sanitizeCueText(s: string): string {
  const stripped = stripBoxes(s);
  // Fragmented extraction: keep only clean English/number phrases.
  if (isFragmentedText(stripped)) return salvageCleanPhrases(stripped).join(' | ');
  return stripped;
}

/** True when extracted text is box/fragment garble and cannot be trusted. */
export function isGarbledText(s: string): boolean {
  const text = clean(s);
  if (!text) return true;
  if (isFragmentedText(text)) return true;
  const boxes = (text.match(BOX_CHARS) || []).length;
  if (boxes === 0) return false;
  const kept = stripBoxes(text);
  // Mostly boxes, or almost nothing readable survives stripping.
  return boxes / text.length > 0.15 || kept.replace(/[^A-Za-z0-9\u0900-\u097F]/g, '').length < 4;
}

/** Keep only readable lines; salvage clean English phrases from garble. */
export function readableLines(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (!isGarbledText(line)) {
      out.push(sanitizeCueText(line));
    } else {
      out.push(...salvageCleanPhrases(line));
    }
  }
  return [...new Set(out.filter(Boolean))];
}

/** Extract readable text lines per slide with pdf.js (already in the app). */
export const LECTURE_PLAN_MAX_SLIDES = 120;

export async function extractSlideTexts(pdf: PDFDocProxy, maxPages = LECTURE_PLAN_MAX_SLIDES): Promise<SlideText[]> {
  const total = Math.min(pdf.numPages, maxPages);
  const slides: SlideText[] = [];
  for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
    try {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      // Group text items into lines by their vertical position.
      const rows = new Map<number, { x: number; text: string; size: number }[]>();
      for (const item of content.items) {
        if (!('str' in item) || !clean(item.str)) continue;
        const y = Math.round(item.transform[5] / 4) * 4;
        const size = Math.abs(item.transform[3]) || item.height || 0;
        const row = rows.get(y) || [];
        row.push({ x: item.transform[4], text: item.str, size });
        rows.set(y, row);
      }
      const lines = [...rows.entries()]
        .sort((a, b) => b[0] - a[0]) // top of slide first
        .map(([, parts]) => clean(parts.sort((a, b) => a.x - b.x).map((p) => p.text).join(' ')))
        .filter((line) => line.length > 1)
        // Drop footers / page numbers / repeated contact lines.
        .filter((line) => !/^\d{1,3}$/.test(line))
        .filter((line) => !/(arenaai\.in|whatsapp|@gmail|https?:\/\/)/i.test(line));
      slides.push({ page: pageNumber, lines: readableLines([...new Set(lines)]).slice(0, 14) });
    } catch {
      slides.push({ page: pageNumber, lines: [] });
    }
  }
  return slides;
}

const shorten = (s: string, max = 150) => (s.length <= max ? s : `${s.slice(0, max - 1).trim()}…`);

/**
 * Deterministic on-device plan from slide headings/bullets.
 * This is NOT AI — callers must label it honestly as a slide-text auto plan.
 * One cue per slide so the cue stays in step with the slide Sir is on.
 */
export function buildSlideTextPlan(slides: SlideText[]): string[] {
  return slides.map(({ page, lines: rawLines }) => {
    const lines = readableLines(rawLines);
    if (lines.length === 0) {
      // No readable text (photo slide, or Hindi extraction garbled
      // into boxes): clean generic cue, never garbled characters.
      return `Slide ${page}: Is slide ke main points samjhaiye, phir ek example dijiye. Students se ek chhota sawaal poochhiye.`;
    }
    const [heading, ...rest] = lines;
    const keyPoints = rest
      .filter((line) => line.length >= 12)
      .slice(0, 2)
      .map((line) => shorten(line, 110));
    const body = keyPoints.length
      ? ` Phir ye points simple shabdon mein samjhaiye: ${keyPoints.join(' | ')}. Ek example dijiye.`
      : ' Isko simple shabdon mein samjhaiye aur ek example dijiye.';
    return `Slide ${page}: Pehle boliye — ${shorten(heading, 110)}.${body}`;
  });
}

/**
 * Optional AI plan via the Teach Board server (key stays server-side).
 * Returns null when AI is not configured on the server, so the caller
 * falls back to the honestly-labelled slide-text plan.
 */
export async function requestAiLecturePlan(slides: SlideText[]): Promise<string[] | null> {
  const payload = slides.map((s) => ({ page: s.page, text: s.lines.join('\n').slice(0, 900) }));
  const res = await fetch('/api/lecture-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slides: payload }),
  });
  if (res.status === 501) return null; // AI not configured on server
  if (!res.ok) throw new Error(`Lecture plan request failed (${res.status})`);
  const data = (await res.json()) as { points?: unknown };
  if (!Array.isArray(data.points)) return null;
  // One cue per slide is the contract (cue follows the slide). A wrong
  // count, an empty cue, or an over-long cue means the AI answer cannot
  // be trusted to stay in step — fall back to the slide-text plan.
  if (data.points.length !== slides.length) return null;
  const points = data.points.map((p) => sanitizeCueText(String(p)).slice(0, 300));
  if (points.some((point) => !point)) return null;
  return points;
}

export function parsePlanText(text: string): string[] {
  return text
    .split('\n')
    .map((line) => sanitizeCueText(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')))
    .filter(Boolean);
}
