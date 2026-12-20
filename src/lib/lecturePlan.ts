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

export function sanitizeCueText(s: string): string {
  return clean(s.replace(BOX_CHARS, ' '));
}

/** True when extracted text is box/garble-heavy and cannot be trusted. */
export function isGarbledText(s: string): boolean {
  const text = clean(s);
  if (!text) return true;
  const boxes = (text.match(BOX_CHARS) || []).length;
  if (boxes === 0) return false;
  const kept = sanitizeCueText(text);
  // Mostly boxes, or almost nothing readable survives stripping.
  return boxes / text.length > 0.15 || kept.replace(/[^A-Za-z0-9\u0900-\u097F]/g, '').length < 4;
}

/** Keep only readable lines; salvage clean fragments from mixed lines. */
export function readableLines(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (!isGarbledText(line)) {
      out.push(sanitizeCueText(line));
    } else {
      const kept = sanitizeCueText(line);
      // Salvage a substantial clean English/number fragment if present.
      if (kept.length >= 12 && /[A-Za-z]{4,}/.test(kept)) out.push(kept);
    }
  }
  return out.filter(Boolean);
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
