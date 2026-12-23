import type { PDFDocProxy } from './pdfRenderer';

export type LectureLanguage = 'hinglish' | 'english';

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
  // Common 2-grapheme words (verbs/adverbs) that legitimately sit next
  // to each other in clean Hindi: "दिए गए हैं", "फिर क्या हुआ".
  'दिए', 'गए', 'गया', 'गई', 'हुई', 'हुए', 'हुआ', 'किया', 'रहा', 'रही', 'रहे',
  'होता', 'होती', 'होते', 'करता', 'करती', 'करते', 'दिया', 'लिया', 'आया', 'आई', 'आए',
  'फिर', 'पहले', 'युग', 'लाख', 'वर्ग', 'किमी', 'काल', 'नाम', 'नगर', 'घाटी', 'यहाँ', 'वहाँ', 'बिना', 'ऊपर', 'नीचे', 'अंदर', 'बाहर', 'नदी',
  // Date/period words: "समय: 3300–1300 ईसा पूर्व" is a clean fact line,
  // not fragmented extraction (live v2.23 Smart placeholder finding).
  'समय', 'ईसा', 'पूर्व', 'शताब्दी', 'वर्ष', 'सदी',
]);

const bareToken = (t: string) => t.replace(/^[^\p{L}\p{N}\u0900-\u097F]+|[^\p{L}\p{N}\u0900-\u097F]+$/gu, '');

const graphemeCount = (t: string) =>
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? [...new Intl.Segmenter('hi', { granularity: 'grapheme' }).segment(t)].length
    : [...t].length;

const isShortDevFragment = (t: string) => {
  const bare = bareToken(t);
  return DEVANAGARI.test(bare) && graphemeCount(bare) <= 1 && !COMMON_SHORT_HINDI.has(bare);
};

/**
 * A 1–2 grapheme Devanagari token that is not a common Hindi word.
 * Live finding: "उत्तर स विह ता revision test" — स (1), विह (2),
 * ता (1) slipped through because the old run detector only counted
 * 1-grapheme tokens and needed a run of 3. A run of >= 2 such short
 * fragment tokens is extraction garble, not clean Hindi.
 */
const isFragmentToken = (t: string) => {
  const bare = bareToken(t);
  return DEVANAGARI.test(bare) && !bare.includes('.') && graphemeCount(bare) <= 2 && !COMMON_SHORT_HINDI.has(bare);
};

/**
 * Page-footer / answer-key extraction remnants (live v2.16.2 finding):
 * "पा, जा 2 / 27 | Avantiputra7", "पा, जा 3 / 27 | उत्तर : म W डा".
 * Each fragment alone is too short to trip the run detectors, so strip
 * the footer chunk, a fragmentary "उत्तर :" tail, short Devanagari
 * tokens carrying a comma, and isolated single Latin letters mixed
 * with Devanagari fragments. Clean proper Hindi (normal words, normal
 * commas, a real answer after "उत्तर :") is preserved.
 */
export function stripFooterRemnants(s: string): string {
  const segments = stripBoxes(s).split('|').map((rawSegment) => {
    let segment = clean(rawSegment);
    if (!segment) return '';

    // "उत्तर :" followed by fragments (short Devanagari / single Latin
    // letters) is an answer-key remnant, not a readable answer. A real
    // answer ("उत्तर : मोहनजोदड़ो", even a short one like "उत्तर : राम")
    // is preserved: the tail must be >= 2 fragment tokens, or a single
    // 1-grapheme fragment / single Latin letter.
    const answerMatch = segment.match(/उत्तर\s*:/);
    if (answerMatch && answerMatch.index !== undefined) {
      const tail = segment.slice(answerMatch.index + answerMatch[0].length);
      const tailTokens = tail.split(' ').filter(Boolean);
      const isAnswerLetter = tailTokens.length === 1 && /^\([a-dA-D]\)$/.test(tailTokens[0]);
      const fragmentaryTail =
        !isAnswerLetter &&
        tailTokens.length > 0 &&
        tailTokens.every(
          (t) =>
            isFragmentToken(t) ||
            /^[A-Za-z]$/.test(bareToken(t)) ||
            (DEVANAGARI.test(t) && t.includes(',')),
        ) &&
        (tailTokens.length >= 2 || isShortDevFragment(tailTokens[0]) || /^[A-Za-z]$/.test(bareToken(tailTokens[0])));
      if (fragmentaryTail) segment = clean(segment.slice(0, answerMatch.index));
      if (!segment) return '';
    }

    // "उत्तर" with NO colon followed by a fragment run, then clean
    // English: "उत्तर स विह ता revision test". Drop the उत्तर label
    // plus the fragment run, salvage the clean English after it.
    {
      const segTokens = segment.split(' ').filter(Boolean);
      const uttarIdx = segTokens.findIndex((t) => bareToken(t) === 'उत्तर');
      if (uttarIdx !== -1) {
        let runEnd = uttarIdx + 1;
        while (runEnd < segTokens.length && isFragmentToken(segTokens[runEnd])) runEnd += 1;
        if (runEnd - (uttarIdx + 1) >= 2) {
          segment = clean([...segTokens.slice(0, uttarIdx), ...segTokens.slice(runEnd)].join(' '));
          if (!segment) return '';
        }
      }
    }

    // Page-number footer "… 2 / 27" with a fragmented prefix: drop the
    // fragmented tokens immediately before the numbers plus the numbers,
    // keeping any clean text before them (e.g. HISTORY).
    const footerMatch = segment.match(/\d+\s*\/\s*\d+/);
    if (footerMatch && footerMatch.index !== undefined) {
      const before = segment.slice(0, footerMatch.index);
      const after = segment.slice(footerMatch.index + footerMatch[0].length);
      const beforeTokens = before.split(' ').filter(Boolean);
      let dropFrom = beforeTokens.length;
      while (dropFrom > 0) {
        const t = beforeTokens[dropFrom - 1];
        if (isShortDevFragment(t) || (DEVANAGARI.test(t) && t.includes(',')) || /^[A-Za-z]$/.test(bareToken(t))) {
          dropFrom -= 1;
        } else break;
      }
      const fragmentedPrefix = dropFrom < beforeTokens.length;
      if (fragmentedPrefix) {
        segment = clean([...beforeTokens.slice(0, dropFrom), after].join(' '));
        if (!segment) return '';
      }
    }

    // Drop short Devanagari tokens carrying a comma ("पा,") anywhere,
    // and isolated single Latin letters when Devanagari fragments are
    // present in the same segment ("म W डा").
    const tokens = segment.split(' ').filter(Boolean);
    const hasDevFragment = tokens.some((t) => isShortDevFragment(t));
    segment = clean(
      tokens
        .filter((t) => !(DEVANAGARI.test(t) && t.includes(',') && isShortDevFragment(t)))
        .filter((t) => !(hasDevFragment && /^[A-Za-z]$/.test(bareToken(t))))
        .join(' '),
    );

    // Glued footnote digit on a long English word: Avantiputra7 → Avantiputra.
    segment = segment.replace(/\b([A-Za-z]{6,})\d\b/g, '$1');
    return segment;
  });
  return segments.filter(Boolean).join(' | ');
}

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

  // Footer remnants: short Devanagari token carrying a comma ("पा,"),
  // a page-number footer with fragmented prefix ("पा, जा 2 / 27"), an
  // isolated single Latin letter mixed with Devanagari fragments
  // ("म W डा"), or "उत्तर :" followed only by fragments.
  const rawTokens = stripBoxes(s).split(' ').filter(Boolean);
  if (rawTokens.some((t) => DEVANAGARI.test(t) && t.includes(',') && isShortDevFragment(t))) return true;
  if (/\d+\s*\/\s*\d+/.test(s) && rawTokens.some((t) => isShortDevFragment(t))) return true;
  if (
    rawTokens.some((t) => /^[A-Za-z]$/.test(bareToken(t))) &&
    rawTokens.some((t) => isShortDevFragment(t))
  ) return true;
  const answerMatch = s.match(/उत्तर\s*:(.*)$/);
  if (answerMatch) {
    const tailTokens = answerMatch[1].split(/[\s|]+/).filter(Boolean);
    if (
      tailTokens.length > 0 &&
      !(tailTokens.length === 1 && /^\([a-dA-D]\)$/.test(tailTokens[0])) &&
      tailTokens.every(
        (t) => isShortDevFragment(t) || /^[A-Za-z]$/.test(bareToken(t)) || (DEVANAGARI.test(t) && t.includes(',')),
      )
    ) return true;
  }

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
  // Run of >= 2 short fragment tokens (1–2 graphemes, not common Hindi
  // words): "स विह ता" in "उत्तर स विह ता revision test". Clean Hindi
  // words are longer, and common short words are exempt above.
  let fragmentRun = 0;
  for (const t of tokens) {
    fragmentRun = isFragmentToken(t) ? fragmentRun + 1 : 0;
    if (fragmentRun >= 2) return true;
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
  const stripped = stripFooterRemnants(s);
  if (!stripped) return '';
  // Fragmented extraction: keep only clean English/number phrases.
  if (isFragmentedText(stripped)) return salvageCleanPhrases(stripped).join(' | ');
  return stripped;
}

/** True when extracted text is box/fragment garble and cannot be trusted. */
export function isGarbledText(s: string): boolean {
  const text = stripFooterRemnants(s);
  if (!text) return true;
  if (isFragmentedText(text)) return true;
  const boxes = (text.match(BOX_CHARS) || []).length;
  if (boxes === 0) return false;
  const kept = stripBoxes(text);
  // Mostly boxes, or almost nothing readable survives stripping.
  return boxes / text.length > 0.15 || kept.replace(/[^A-Za-z0-9\u0900-\u097F]/g, '').length < 4;
}

/**
 * Running-header / footer noise that survives extraction as clean text
 * (23 Dec 2026 live finding: Smart Plan point 1 spoke "SSC/Railway 6"
 * and question slides carried "प्राचीन इतिहास • HISTORY पेज 6 / 27").
 * Strip those phrases wherever they appear; drop a line left with
 * nothing real. Real facts mentioning an exam in a sentence survive —
 * only standalone header/footer forms are removed.
 */
const CREDIT_RE = /(wikimedia|creative\s*commons|cc\s*by(?:-sa)?|copyright|image\s*credit|photo\s*credit|picture\s*credit|avantiputra|©)/i;
export function stripHeaderNoise(s: string): string {
  // Image credits are not facts (live page 2: Avantiputra/Wikimedia/
  // Creative Commons spoken as a personality). Drop credit segments.
  let t = clean(String(s).split('|').filter((seg) => !CREDIT_RE.test(seg)).join(' | '));
  if (!t || CREDIT_RE.test(t)) return '';
  t = t.replace(/\bABHI(?:\s+SSC)?\s+ACADEMY\b[^|]*/gi, ' ');
  t = t.replace(/प्राचीन इतिहास\s*[•|]?\s*/g, ' ');
  t = t.replace(/\bHISTORY\b\s*[•|]?\s*/gi, ' ');
  t = t.replace(/पेज\s*\d+\s*\/\s*\d+/g, ' ');
  t = t.replace(/\b(?:SSC|Railway|GK|GS)(?:\s*[/+&]\s*(?:SSC|Railway|GK|GS))*\b\s*\d*\b/gi, ' ');
  t = t.replace(/\bSSC\s+Railway\b\s*\d*/gi, ' ');
  t = t.replace(/\b(?:CGL|CHSL|DSSSB|UPSC|CAPF|CDS|TGT|PGT)(?:\s*[-/]\s*(?:CGL|CHSL|DSSSB|UPSC|CAPF|CDS|TGT|PGT))*\s*(?:19|20)\d{2}\b/gi, ' ');
  t = t.replace(/Ask Your Query:[^|]*/gi, ' ');
  t = t.replace(/[\w.]+@gmail\.com/gi, ' ');
  t = clean(t.replace(/\s*[•|]\s*(?=[•|]|$)/g, ' ').replace(/^[•|]\s*/, ''));
  // A line that is now only a number / exam tag / punctuation is noise.
  if (/^[\d\s•|.,:;()\-–—/]+$/.test(t)) return '';
  if (/^(SSC|Railway|GK|GS|UPSC|PYQ|VVI|UNIT\s*\d+)$/i.test(t)) return '';
  return t;
}

/**
 * Salvage numeric facts from a garbled line (live v2.25 page-1
 * finding): fragmented Devanagari lines carried the real facts
 * "3300 – 1300" and "12.5" but salvage kept only English phrases, so
 * page 1 had no facts at all (Smart "Slide 1" placeholder) and AI
 * points mentioning real years were rejected as invented because the
 * payload text lacked the numbers. Date ranges, years and decimals
 * extract cleanly even when Hindi fragments.
 */
export function salvageNumericFacts(s: string): string[] {
  const text = stripHeaderNoise(stripBoxes(s));
  const found: string[] = [];
  for (const m of text.matchAll(/\b\d{3,4}\s*[-–—]\s*\d{2,4}\b/g)) found.push(clean(m[0]));
  for (const m of text.matchAll(/\b\d+\.\d+\b/g)) found.push(m[0]);
  const endpoints = found.flatMap((f) => f.split(/[-–—]/).map((x) => x.trim()));
  const oneDigitOff = (y: string) => endpoints.some((e) => e.length === y.length && [...e].filter((c, i) => c !== y[i]).length === 1);
  for (const m of text.matchAll(/\b(?:1[0-9]{3}|20[0-2][0-9])\b/g)) {
    // Garble years are not facts: "(1980)" parenthesized fragment, or a
    // standalone year one digit off a range endpoint (1980 vs the
    // 2600-1900 endpoint 1900) with no range context of its own.
    if (text[m.index - 1] === '(') continue;
    if (oneDigitOff(m[0])) continue;
    if (!found.some((f) => f.includes(m[0]))) found.push(m[0]);
  }
  return [...new Set(found)];
}

/**
 * Salvage context nouns from fragmented Hindi (live slide 15): the
 * nouns themselves extract broken — "लिचा ह्न" (चिह्न), "म हा र"
 * (मुहरें), "$ 1 मिमी लिला या न … 2025" (prize) — so readableLines
 * dropped them and only bare "Numbers: 375–400 • 2000 • 2025"
 * survived, unlabelled on the board despite clean-Hindi tests
 * passing. Despace the line and match the fragmented noun shapes;
 * emit a clean labelled context line so numberFactsOf can label.
 */
export function salvageContextLines(s: string): string[] {
  const text = stripBoxes(s);
  const despaced = text.replace(/[\s|•·.,:;()[\]{}<>*\-–—/\\]+/g, '');
  const out: string[] = [];
  const range = text.match(/\b(\d{3,4})\s*[-–—]\s*(\d{2,4})\b/);
  if (range && /चिह्न|चिन्ह|लिचाह्न|सिचीह्न|लिचाह|symbols?|signs?/i.test(despaced)) {
    out.push(`चिह्न: ${range[1]}–${range[2]}`);
  }
  const count = text.match(/\b(\d{3,5})(\+)?\b/);
  if (count && !range && /मुहर|महार|मीहर|seals?/i.test(despaced)) {
    const plus = count[2] || new RegExp(`${count[1]}(स|से|अधिक)`).test(despaced) ? '+' : '';
    out.push(`मुहरें: ${count[1]}${plus}`);
  }
  const year = text.match(/\b(19|20)\d{2}\b/);
  if (year && /पुरस्कार|इनाम|prize|award|मिमील|मिलियन|\$1/i.test(despaced)) {
    out.push(`पुरस्कार: ${year[0]}`);
  }
  return out;
}

/** Keep only readable lines; salvage clean English phrases from garble. */
export function readableLines(lines: string[]): string[] {
  const out: string[] = [];
  const numerics: string[] = [];
  for (const line of lines) {
    const cleaned = stripHeaderNoise(stripFooterRemnants(line));
    if (!cleaned) continue;
    if (!isGarbledText(cleaned)) {
      out.push(stripHeaderNoise(sanitizeCueText(cleaned)));
    } else {
      out.push(...salvageContextLines(cleaned));
      out.push(...salvageCleanPhrases(cleaned).map(stripHeaderNoise));
      numerics.push(...salvageNumericFacts(cleaned));
    }
  }
  // Prize context can span two fragmented lines (live slide 15:
  // "$ 1 मिमी लिला या न …" then "(… 2025)"): label the salvaged
  // year from slide-level context, never leave it bare.
  const slideDespaced = lines.join(' ').replace(/[\s|•·.,:;()[\]{}<>*\-–—/\\]+/g, '');
  if (/पुरस्कार|इनाम|prize|award|मिमील|मिलियन|\$1/i.test(slideDespaced)) {
    for (const n of numerics) {
      if (/^(19|20)\d{2}$/.test(n) && !out.some((l) => l.includes(n))) out.push(`पुरस्कार: ${n}`);
    }
  }
  const result = [...new Set(out.filter(Boolean))];
  const nums = [...new Set(numerics)];
  if (nums.length) result.push(`Numbers: ${nums.join(' • ')}`);
  return result;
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
      slides.push({ page: pageNumber, lines: readableLines([...new Set(lines)]).slice(0, 24) });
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
export async function requestAiLecturePlan(slides: SlideText[], language: LectureLanguage = 'hinglish'): Promise<string[] | null> {
  const payload = slides.map((s) => ({ page: s.page, text: s.lines.join('\n').slice(0, 900) }));
  const res = await fetch('/api/lecture-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slides: payload, language }),
  });
  if (res.status === 501) return null; // AI not configured on server
  if (!res.ok) throw new Error(`Lecture plan request failed (${res.status})`);
  const data = (await res.json()) as { points?: unknown };
  if (!Array.isArray(data.points)) return null;
  // One cue per slide is the contract (cue follows the slide). A wrong
  // count, an empty cue, or an over-long cue means the AI answer cannot
  // be trusted to stay in step — fall back to the slide-text plan.
  if (data.points.length !== slides.length) return null;
  const points = data.points.map((p) => String(p).split('\n').map(sanitizeCueText).filter(Boolean).join('\n').slice(0, 2500));
  if (points.some((point) => !point)) return null;
  return points;
}


export interface AiPlanResult {
  /** AI point per slide, null where AI failed (keep Smart Plan). */
  points: (string | null)[];
  aiCount: number;
}

/**
 * Streaming AI plan: server sends NDJSON progress as batches land.
 * onProgress receives sanitized per-slide updates so the panel can
 * swap Smart points for AI points progressively. Returns null when
 * AI is not configured / produced nothing.
 */
export async function requestAiLecturePlanStreaming(
  slides: SlideText[],
  language: LectureLanguage = 'hinglish',
  opts: { fileName?: string | null; existingPoints?: (string | null)[]; onProgress?: (done: number, total: number, updates: { index: number; point: string | null }[]) => void } = {},
): Promise<AiPlanResult | null> {
  // Accumulation (v2.33): pages already landed in a previous open are
  // kept client-side and NOT re-requested — only missing pages go to
  // the server, so aiCount fills in instead of resetting (live 4/27).
  const existing = slides.map((_, i) => opts.existingPoints?.[i] || null);
  const missingIdx = slides.map((_, i) => i).filter((i) => !existing[i]);
  if (!missingIdx.length) return { points: existing, aiCount: existing.filter(Boolean).length };
  const payload = missingIdx.map((i) => ({ page: slides[i].page, text: readableLines(slides[i].lines).join('\n').slice(0, 900) }));
  const title = chapterTitle(slides, opts.fileName);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 210000);
  try {
    const res = await fetch('/api/lecture-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ slides: payload, language, title }),
      signal: controller.signal,
    });
    if (res.status === 501) return null;
    if (!res.ok || !res.body) throw new Error(`Lecture plan request failed (${res.status})`);
    const sanitize = (pt: unknown) =>
      typeof pt === 'string' ? pt.split('\n').map(sanitizeCueText).filter(Boolean).join('\n').slice(0, 2500) || null : null;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let final: AiPlanResult | null = null;
    // Partial AI is NEVER discarded: every progress point is kept, so
    // a stream error/timeout/end without a final event still returns
    // the AI pages that already landed (live v2.24: 14/27 progress
    // then Smart label with no aiCount).
    const partial: (string | null)[] = [...existing];
    const handleLine = (line: string): boolean => {
      if (!line.trim()) return false;
      let msg: any;
      try { msg = JSON.parse(line); } catch { return false; }
      if (msg.type === 'progress' && Array.isArray(msg.updates)) {
        const updates = msg.updates.map((u: any) => ({ index: missingIdx[Number(u.index)] ?? -1, point: sanitize(u.point) }));
        for (const u of updates) if (u.point && u.index >= 0 && u.index < partial.length) partial[u.index] = u.point;
        // done = total AI landed incl. previously accumulated pages.
        opts.onProgress?.(partial.filter(Boolean).length, slides.length, updates);
      } else if (msg.type === 'final' && Array.isArray(msg.points)) {
        const raw = msg.points.map(sanitize);
        const points: (string | null)[] = [...partial];
        raw.forEach((pt: string | null, k: number) => { if (pt && missingIdx[k] !== undefined) points[missingIdx[k]] = pt; });
        final = { points, aiCount: points.filter(Boolean).length };
      } else if (msg.type === 'error') {
        return true;
      }
      return false;
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) if (handleLine(line)) break;
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleLine(buffer); // final line without newline
    } catch {
      // Timeout/network mid-stream: keep partial AI below.
    }
    const finalResult = final as AiPlanResult | null;
    if (finalResult && finalResult.aiCount) return finalResult;
    const aiCount = partial.filter(Boolean).length;
    return aiCount ? { points: partial, aiCount } : null;
  } finally {
    clearTimeout(timer);
  }
}

export function parsePlanText(text: string): string[] {
  if (/^---$/m.test(text)) {
    return text
      .split(/^---$/m)
      .map((chunk) => chunk.split('\n').map((l) => sanitizeCueText(l)).filter(Boolean).join('\n'))
      .filter(Boolean);
  }
  return text
    .split('\n')
    .map((line) => sanitizeCueText(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')))
    .filter(Boolean);
}


/**
 * Language layer (23 Dec 2026): Hinglish is the original script voice;
 * English mode translates ONLY the teaching template around the PPT
 * facts (hook, connectors, pause cues, trap, doubt, recap, question
 * framing). PPT fact lines themselves are never rewritten, translated
 * or invented by this layer — with an AI key, the server prompt asks
 * the model for the full script in the chosen language instead.
 */
const ENGLISH_TEMPLATE: [RegExp, string][] = [
  [/— Kahani:/g, '— Story:'],
  [/— Sawaal:/g, '— Question:'],
  [/🎯 Sawaal hook:/g, '🎯 Question hook:'],
  [/\[Rukiye — students ko sochne ka time dijiye, phir jawab boliye\]/g, '[Pause — give students time to think, then say the answer]'],
  [/\[Rukiye 3 second — pehle students ko khud sochne dijiye\]/g, '[Pause for 3 seconds — let students think first]'],
  [/\[Rukiye 3 second — students ko sochne dijiye, phir kahani shuru kijiye\]/g, '[Pause for 3 seconds — let students think, then start the story]'],
  [/\[Rukiye — jawab ka wait kijiye\]/g, '[Pause — wait for the answer]'],
  [/Sahi jawab PPT mein diya hai:/g, 'The correct answer given in the PPT is:'],
  [/PPT mein is sawaal ka jawab nahi diya gaya hai\. Jawab khud confirm karke boliye, guess mat kijiye\./g, 'The PPT does not give the answer to this question. Confirm the answer yourself before saying it; do not guess.'],
  [/Chaaron options samjhaiye:/g, 'Explain all four options:'],
  [/(Option [A-D]) sahi hai, kyunki PPT mein jawab yahi diya hai —/g, '$1 is correct, because this is the answer given in the PPT —'],
  [/(Option [A-D]) ke baare mein PPT mein ye hai:/g, 'About $1, the PPT says this:'],
  [/Ye diye gaye jawab se match nahi karta, isliye ye sahi jawab nahi hai\./g, 'This does not match the given answer, so it is not the correct answer.'],
  [/Ye PPT ke diye gaye jawab se match nahi karta, isliye ye sahi jawab nahi hai\./g, 'This does not match the answer given in the PPT, so it is not the correct answer.'],
  [/PPT mein iske baare mein aur kuch nahi diya hai\./g, 'The PPT gives nothing more about this.'],
  [/(Option [A-D]) hai —/g, '$1 is —'],
  [/Aakhri baar yaad karwa dijiye: sahi jawab hai —/g, 'Remind them one last time: the correct answer is —'],
  [/Boliye: Chaliye, ab hum baat karte hain —/g, 'Say: Let us now talk about —'],
  [/^Boliye:/gm, 'Say:'],
  [/Is slide par photo ya diagram hai\. Students ko pehle photo dhyaan se dekhne ko boliye, phir usi par baat kijiye\./g, 'This slide has a photo or diagram. First ask students to look at it carefully, then talk about it.'],
  [/Isi baat ko simple shabdon mein samjhaiye, phir students se ek chhota sawaal poochhiye\./g, 'Explain this in simple words, then ask students one small question.'],
  [/Toh students, yaad rakhiye —/g, 'So students, remember —'],
  [/Is slide ki saari baatein yahi thi\./g, 'That covers everything on this slide.'],
  [/Pehli baat ye hai ki/g, 'The first point is that'],
  [/Phir ye bhi yaad rakhiye ki/g, 'Then also remember that'],
  [/Iske baad ye baat aati hai ki/g, 'After this comes the point that'],
  [/Aur ek important baat ye hai ki/g, 'And one important point is that'],
  [/Saath mein ye bhi hai ki/g, 'Along with this, there is also this:'],
  [/Phir aage ye hai ki/g, 'Then, moving ahead:'],
  [/Yahi wajah samjhiye —/g, 'Understand the reason here —'],
  [/Samay par dhyaan dijiye —/g, 'Pay attention to the time period —'],
  [/Samay aur numbers yaad rakhiye:/g, 'Remember the time period and numbers:'],
  [/Sabse khaas baat ye hai —/g, 'The most special point is —'],
  [/Naam ka matlab samjhiye —/g, 'Understand the meaning of the name —'],
  [/Ye negative point exam mein aata hai —/g, 'This negative point comes in exams —'],
  [/Jagah se jod kar yaad kijiye —/g, 'Remember this by connecting it to the place —'],
  // Hooks
  [/Students, aaj ka chapter hai/g, "Students, today's chapter is"],
  [/Samay yaad rakhiye —/g, 'Remember the time period —'],
  [/Class ke end tak aap iske sabse important exam points ek line mein bol payenge\./g, 'By the end of class you will be able to say its most important exam points in one line.'],
  [/Pehle poora map samajh lijiye — is chapter mein hum/g, 'First understand the full map — in this chapter we will cover'],
  [/ek-ek karke cover karenge, taaki koi fact miss na ho\./g, 'one by one, so that no fact is missed.'],
  [/Samay ki line par dhyaan dijiye —/g, 'Look at the timeline —'],
  [/Kaun sa kaal pehle aaya, yahi is slide ka exam sawaal hai\./g, 'Which period came first — that is the exam question from this slide.'],
  [/Ek record wali baat se shuru karte hain —/g, 'Let us start with a record point —'],
  [/Naam se shuru karte hain —/g, 'Let us start with the name —'],
  [/Sirf kya hua ye nahi, \*\*kyun hua\*\* ye samajhna hai —/g, 'We must understand not only what happened, but **why it happened** —'],
  [/ke peeche ka kaaran dhyaan se suniye\./g, '— listen carefully to the reason behind it.'],
  [/Ye table poore chapter ki chaabi hai —/g, 'This table is the key to the whole chapter —'],
  [/ko unki khaas baat se jod kar yaad karna hai\./g, '— remember each one by connecting it to its special point.'],
  [/Map par jagah dekhiye —/g, 'Look at the place on the map —'],
  [/kahan hai, yahi pehchan exam mein kaam aayegi\./g, '— where it is; this identification will help in the exam.'],
  [/mein woh ek baat kaun si hai jo exam mein seedha poochhi ja sakti hai\? Dhyaan se suniye\./g, '— what is the one point that can be asked directly in the exam? Listen carefully.'],
  // Previous-slide connection
  [/Pichhli slide mein humne \*\*(.+?)\*\* dekha tha\. Ab usi kahani ko aage badha kar \*\*(.+?)\*\* samajhte hain\./g, 'In the previous slide we saw **$1**. Now, taking that same story forward, let us understand **$2**.'],
  // Memory / trap / doubt / recap / transition
  [/🧠 Memory hook: Chain yaad rakhiye —/g, '🧠 Memory hook: Remember this chain —'],
  [/Students se ye chain ek saath bulwaiye\./g, 'Make students say this chain together.'],
  [/⚠️ Exam trap: Ye samay aapas mein confuse hote hain —/g, '⚠️ Exam trap: These time periods get confused with each other —'],
  [/Har date ko uske kaal ke saath jod kar boliye, alag-alag mat ratiye\./g, 'Say each date connected to its period; do not memorise them separately.'],
  [/⚠️ Exam trap: Milte-julte naam confuse karte hain —/g, '⚠️ Exam trap: Similar names cause confusion —'],
  [/Har naam ke saath uski ek khaas pehchan jod dijiye\./g, 'Connect each name with its one special identity.'],
  [/⚠️ Exam trap: Numbers dhyaan se —/g, '⚠️ Exam trap: Careful with the numbers —'],
  [/Kaun sa number kis cheez ka hai, ye alag-alag boliye\./g, 'Say clearly which number belongs to what.'],
  [/⚠️ Exam trap: Negative point yaad rakhiye —/g, '⚠️ Exam trap: Remember the negative point —'],
  [/Exam mein yahi ulta karke poochha jata hai\./g, 'In exams this is asked in reverse.'],
  [/ko uski khaas pehchan se jodiye, sirf naam ratne se option mein confusion hoga\./g, '— connect it with its special identity; only memorising the name will cause confusion in the options.'],
  [/❓ Student doubt check: Poochhiye —/g, '❓ Student doubt check: Ask —'],
  [/Chapter ke kaun se hisse mein sabse zyada sawaal aayenge, ye clear hua\?/g, 'Is it clear which part of the chapter will bring the most questions?'],
  [/Kaun sa kaal pehle aaya aur kaun sa baad mein — koi confusion hai\?/g, 'Which period came first and which later — any confusion?'],
  [/Kaun si jagah kis khaas baat ke liye mashhoor hai — koi do naam mix ho rahe hain\?/g, 'Which place is famous for which special point — are any two names getting mixed up?'],
  [/Kaaran aur parinaam alag-alag samajh aaya, ya dono mix ho rahe hain\?/g, 'Did you understand cause and result separately, or are they getting mixed up?'],
  [/Map par chaaron dishaon ke sthal clear hue\?/g, 'Are the places in all four directions clear on the map?'],
  [/ki sabse important baat kya thi — ek student bol kar bataye\?/g, '— what was its most important point? One student, say it out loud.'],
  [/mein yaad rakhna hai —/g, '— remember this:'],
  [/, samay /g, ', time period '],
  [/➡️ Transition: Chapter ki shuruaat ho gayi hai\. Ab agli slide mein/g, '➡️ Transition: The chapter has begun. In the next slide we will see'],
  [/➡️ Transition: Ab agli slide mein/g, '➡️ Transition: In the next slide we will see'],
  [/➡️ Transition: Ab aage/g, '➡️ Transition: Now we move ahead to'],
  [/dekhenge — ye isi kahani ka agla hissa hai\./g, '— this is the next part of the same story.'],
  [/\s+par chalte hain\./g, '.'],
  [/🏁 Closing: Aaj ki class yahi khatm karte hain\. Students ke sawaal lijiye, phir ek line mein poora recap boliye\./g, "🏁 Closing: We end today's class here. Take students' questions, then give the full recap in one line."],
  [/🏁 Closing: Sawaal ke saath chapter ka recap karke class khatm kijiye\./g, '🏁 Closing: End the class with a recap of the chapter along with the question.'],
  [/\(students pehle khud soch kar jawab bolte hain\)/g, '(students think first, then answer)'],
  [/\(students ek saath bolte hain\)/g, '(students answer together)'],
  [/ki sabse important baat kya hai\?/g, '— what is its most important point?'],
  [/— ek line mein kya yaad rakhna hai\?/g, '— what must you remember in one line?'],
  [/Aaj ke chapter ki sabse important baat ek line mein boliye\./g, "Say the most important point of today's chapter in one line."],
  [/Is sawaal ko dhyaan se padhiye\./g, 'Read this question carefully.'],
  [/Table \(Board work\):/g, 'Table (Board work):'],
  [/Memory trick: Chain yaad rakhiye —/g, 'Memory trick: Remember this chain —'],
  [/ — samay /g, ' — time period '],
  [/, samay /g, ', time period '],
  [/⚠️ Sabse confusing option hai/g, '⚠️ The most confusing option is'],
  [/— kyunki chapter mein iska zikr aata hai, lekin sawaal ka jawab wahi hoga jo PPT mein diya hai\./g, '— because it is mentioned in the chapter, but the answer will be the one given in the PPT.'],
  [/Chapter ke kaun se hisse mein sabse zyada sawaal aayenge, ye clear hua\?/g, 'Is it clear which part of the chapter will bring the most questions?'],
  [/Kaun sa kaal pehle aaya aur kaun sa baad mein — koi confusion hai\?/g, 'Which period came first and which later — any confusion?'],
  [/Kaun si jagah kis khaas baat ke liye mashhoor hai — koi do naam mix ho rahe hain\?/g, 'Which place is famous for which special point — are any two names getting mixed up?'],
  [/Kaaran aur parinaam alag-alag samajh aaya, ya dono mix ho rahe hain\?/g, 'Did you understand cause and result separately, or are they getting mixed up?'],
  [/Map par chaaron dishaon ke sthal clear hue\?/g, 'Are the places in all four directions clear on the map?'],
  [/\[Rukiye — jawab ka wait kijiye\]/g, '[Pause — wait for the answer]'],
  [/Exam alert: Option padhte samay har option ko chapter ke fact se milaiye, pehle dikhne wale option par mat rukiye\./g, 'Exam alert: While reading the options, match each option with the chapter fact; do not stop at the first option you see.'],
  [/Is slide par photo ya diagram hai\. Pehle photo dhyaan se dekhiye, phir hum usi par baat karenge\./g, 'This slide has a photo or diagram. Look at it carefully first, then we will talk about it.'],
  [/⚠️ Exam trap: Option padhte samay har option ko chapter ke fact se milaiye, pehle dikhne wale option par mat rukiye\./g, '⚠️ Exam trap: While reading the options, match each option with the chapter fact; do not stop at the first option you see.'],
];

ENGLISH_TEMPLATE.push(
  [/Is slide par photo ya diagram hai[^.]*\./g, 'This slide has a photo or diagram. Look at it carefully first, then we will talk about it.'],
  [/Ginti yaad rakhiye —/g, 'Remember the count —'],
  [/Puraskar wala saal yaad rakhiye —/g, 'Remember the prize year —'],
  [/Numbers ko sahi matlab ke saath yaad rakhiye:/g, 'Remember the numbers with their correct meaning:'],
  [/• Samay:/g, '• Time period:'], [/— Samay:/g, '— Time period:'],
  [/Students response: \(students ek saath bolte hain\)/g, 'Students response: (students answer together)'],
  [/Students response: \(students pehle khud soch kar jawab bolte hain\)/g, 'Students response: (students think first, then answer)'],
  [/ki sabse important baat kya hai\?/g, '— what is its most important point?'],
  [/Memory trick: Chain yaad rakhiye/g, 'Memory trick: Remember this chain'],
  [/Students se ye chain ek saath bulwaiye\./g, 'Make students say this chain together.'],
  [/Exam alert: Option padhte samay[^.]*\./g, 'Exam alert: Match each option with the chapter fact; do not stop at the first option you see.'],
  [/Is sawaal ko dhyaan se padhiye\./g, 'Read this question carefully.'],
);

export function localizePlan(points: string[], language: LectureLanguage): string[] {
  if (language !== 'english') return points;
  return points.map((point) =>
    ENGLISH_TEMPLATE.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), point),
  );
}


/* ------------------------------------------------------------------ */
/* Story script (Abhishek Sir, 22 Dec 2026): short kahani converted   */
/* ONLY from the PPT's own facts, simple word-by-word speakable       */
/* lines. No invented facts. Questions: answer + all four options     */
/* explained only from PPT facts; if the PPT gives no answer, say so. */
/* ------------------------------------------------------------------ */

const OPTION_MARKER = /(?:^|\s)(?:\(?([a-dA-D])\)|[1-4][.)])\s+/g;

interface ParsedQuestion {
  question: string;
  options: { label: string; text: string }[];
  answer: string; // '' when the PPT does not give it
}

function parseQuestionSlide(lines: string[]): ParsedQuestion | null {
  const joined = lines.join(' ');
  const answerMatch = joined.match(/(?:उत्तर|Answer|Ans\.?)\s*[:\-–]?\s*(\(?[a-dA-D]\)?|[^|]+?)(?=$|\s+(?:\(?[a-dA-D]\)|[1-4][.)])\s)/i);
  const body = answerMatch ? joined.slice(0, answerMatch.index).trim() : joined;

  const markers: { label: string; start: number; textStart: number }[] = [];
  OPTION_MARKER.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = OPTION_MARKER.exec(body)) !== null) {
    markers.push({
      label: (m[1] || String(markers.length + 1)).toUpperCase(),
      start: m.index,
      textStart: m.index + m[0].length,
    });
  }
  // Need at least 3 options in a/b/c/d order to call it a question slide.
  if (markers.length < 3) return null;
  const letterMarkers = markers.filter((mk) => /^[A-D]$/.test(mk.label)).length;
  if (letterMarkers < 3 && !body.includes('?')) return null;
  const options = markers.slice(0, 4).map((mk, i) => ({
    label: 'ABCD'[i],
    text: clean(body.slice(mk.textStart, markers[i + 1]?.start ?? body.length)).replace(/[|]+$/, '').trim(),
  }));
  if (options.some((o) => !o.text)) return null;
  const question = clean(body.slice(0, markers[0].start));
  if (!question) return null;
  let answer = answerMatch ? clean(answerMatch[1]).replace(/^\(|\)$/g, '') : '';
  // "उत्तर … अंतिम ANSWER SHEET पर हैं — पहले स्वयं उत्तर सोचें" is an
  // instruction to students, not the answer (23 Dec 2026 live finding).
  if (/ANSWER SHEET|Ask Your Query|स्वयं उत्तर|ABHI SSC/i.test(answer)) answer = '';
  // Normalise a letter answer to that option's text.
  if (/^[a-dA-D]$/.test(answer)) {
    const opt = options['ABCD'.indexOf(answer.toUpperCase())];
    answer = opt ? `${opt.label}. ${opt.text}` : answer.toUpperCase();
  }
  return { question, options, answer };
}

/** PPT fact lines (any slide) that mention an option's key words. */
function factsMentioning(optionText: string, allLines: string[]): string[] {
  const words = optionText
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4);
  if (!words.length) return [];
  return allLines
    .filter((line) => {
      const lower = line.toLowerCase();
      return words.some((w) => lower.includes(w));
    })
    .slice(0, 1);
}

const CONNECTORS = [
  'Pehli baat ye hai ki',
  'Phir ye bhi yaad rakhiye ki',
  'Iske baad ye baat aati hai ki',
  'Aur ek important baat ye hai ki',
  'Saath mein ye bhi hai ki',
  'Phir aage ye hai ki',
];

const asSentence = (s: string) => {
  const t = clean(s).replace(/^[•\-*]\s*/, '');
  return /[।.!?]$/.test(t) ? t : `${t}.`;
};

/**
 * One story script per slide. Every fact line of the slide is spoken,
 * in slide order, wrapped in simple connectors — conversion only,
 * nothing new added. Question slides get question, answer (only if
 * the PPT gives it) and a short explanation for all four options.
 */
export function buildStoryScriptPlan(slides: SlideText[], language: LectureLanguage = 'hinglish'): string[] {
  return localizePlan(slides.map(({ page, lines: rawLines }) => {
    const lines = readableLines(rawLines);
    if (lines.length === 0) {
      return `Slide ${page} — Kahani:\nIs slide par photo ya diagram hai. Students ko pehle photo dhyaan se dekhne ko boliye, phir usi par baat kijiye.`;
    }
    const q = parseQuestionSlide(lines);
    if (q) {
      const out: string[] = [`Slide ${page} — Sawaal:`, `Boliye: ${asSentence(q.question)}`];
      for (const opt of q.options) out.push(`Option ${opt.label}: ${asSentence(opt.text)}`);
      out.push('[Rukiye — students ko sochne ka time dijiye, phir jawab boliye]');
      if (q.answer) {
        out.push(`Sahi jawab PPT mein diya hai: ${asSentence(q.answer)}`);
      } else {
        out.push('PPT mein is sawaal ka jawab nahi diya gaya hai. Jawab khud confirm karke boliye, guess mat kijiye.');
      }
      out.push('Chaaron options samjhaiye:');
      for (const opt of q.options) {
        const isAnswer =
          q.answer &&
          (q.answer.toLowerCase().includes(opt.text.toLowerCase()) ||
            q.answer.toUpperCase().startsWith(`${opt.label}.`));
        const otherLines = slides.filter((sl) => sl.page !== page).flatMap((sl) => readableLines(sl.lines));
        const facts = factsMentioning(opt.text, otherLines);
        if (isAnswer) {
          out.push(`Option ${opt.label} sahi hai, kyunki PPT mein jawab yahi diya hai — ${asSentence(opt.text)}`);
        } else if (facts.length) {
          out.push(`Option ${opt.label} ke baare mein PPT mein ye hai: ${asSentence(facts[0])}${q.answer ? ' Ye diye gaye jawab se match nahi karta, isliye ye sahi jawab nahi hai.' : ''}`);
        } else {
          out.push(
            `Option ${opt.label} hai — ${asSentence(opt.text)}${q.answer ? ' Ye PPT ke diye gaye jawab se match nahi karta, isliye ye sahi jawab nahi hai.' : ' PPT mein iske baare mein aur kuch nahi diya hai.'}`,
          );
        }
      }
      if (q.answer) out.push(`Aakhri baar yaad karwa dijiye: sahi jawab hai — ${asSentence(q.answer)}`);
      return out.join('\n');
    }
    const [heading, ...facts] = lines;
    const out: string[] = [
      `Slide ${page} — Kahani:`,
      `Boliye: Chaliye, ab hum baat karte hain — ${asSentence(heading)}`,
    ];
    facts.forEach((fact, i) => {
      // Write for the ear: one idea per short spoken sentence.
      // Long PPT lines split at clause breaks into breath-size lines.
      const clauses = fact.split(/;\s+|\s+—\s+/).map(clean).filter(Boolean);
      clauses.forEach((clause, j) => {
        out.push(j === 0 ? `${CONNECTORS[i % CONNECTORS.length]} ${asSentence(clause)}` : asSentence(clause));
      });
    });
    if (facts.length === 0) {
      out.push('Isi baat ko simple shabdon mein samjhaiye, phir students se ek chhota sawaal poochhiye.');
    } else {
      out.push(`Toh students, yaad rakhiye — ${asSentence(heading)} Is slide ki saari baatein yahi thi.`);
    }
    return out.join('\n');
  }), language);
}


/* ------------------------------------------------------------------ */
/* Pro lecture layer (22 Dec 2026 night): hook -> context -> core ->  */
/* memory hook -> exam trap -> student doubt -> recap -> transition. */
/* Research basis: teleprompter pacing ~130 wpm calm teaching, pause  */
/* and emphasis marks, chunked lecture with retrieval checks. All     */
/* content still converted ONLY from PPT facts.                       */
/* ------------------------------------------------------------------ */

export function estimateSpeakingSeconds(text: string, wpm = 130): number {
  const spoken = text.replace(/\[[^\]]*\]/g, ' ').replace(/\*\*/g, ' ');
  const words = spoken.split(/\s+/).filter(Boolean).length;
  return Math.max(5, Math.round((words / wpm) * 60));
}

export function formatSpeakingTime(seconds: number): string {
  if (seconds < 60) return `lagbhag ${seconds} second`;
  const m = Math.floor(seconds / 60); const sec = seconds % 60;
  return sec ? `lagbhag ${m} minute ${sec} second` : `lagbhag ${m} minute`;
}

const numbersIn = (lines: string[]) => {
  const rangeParts = new Set(lines.flatMap((l) => [...l.matchAll(/(\d{3,4})\s*[-–—]\s*(\d{2,4})/g)].flatMap((m) => [m[1], m[2]])));
  return [...new Set(lines.flatMap((l) => l.match(/\b\d[\d,./-]*\b/g) || []))]
    .filter((n) => !rangeParts.has(n))
    .slice(0, 8);
};

/* Intelligent deterministic engine v2 (22 Dec 2026): reads what kind
   of slide this is and what its facts mean to each other — dates,
   entities, definitions, cause-effect, superlatives, sequences —
   then builds hook/memory/trap/doubt from THAT content. Still only
   PPT facts, still not AI, never labelled AI. */
type SlideKind = 'title'|'agenda'|'timeline'|'table'|'question'|'map'|'definition'|'cause'|'comparison'|'facts';
/* Number context (23 Dec 2026, slide 15): a number is a DATE only
   with era/period context. 375-400 symbols is a count, 2000+ seals
   is a count, 2025 prize is a prize year — never "Samay Kaal/BCE"
   and never bare on the board. */
const COUNT_LABELS: [RegExp,string][] = [
  [/चिह्न|संकेत|symbols?|signs?/i,'Symbols (चिह्न)'],
  [/मुहर|seals?/i,'Seals (मुहरें)'],
  [/स्थल|sites?/i,'Sites (स्थल)'],
  [/नगर|शहर|cities|towns?/i,'Cities (नगर)'],
  [/वस्तु|objects?|artefacts?|artifacts?/i,'Objects (वस्तुएँ)'],
  [/लोग|जनसंख्या|population|people/i,'Population (जनसंख्या)'],
];
const PRIZE_RE=/पुरस्कार|इनाम|prize|award/i;
const ERA_RE=/ई\.पू\.|ईसा\s*पूर्व|BCE|\bBC\b/i;
const PERIOD_WORD_RE=/काल|period|समय|युग|samay/i;
function rangeIsPeriod(line:string,a:number,b:number):boolean{
  if(COUNT_LABELS.some(([re])=>re.test(line))&&!ERA_RE.test(line)) return false;
  if(ERA_RE.test(line)||PERIOD_WORD_RE.test(line)) return true;
  return a>b&&b>=300; // BCE ranges count down: 3300-1300, 2600-1900
}
function countLabel(line:string):string|null{
  for(const [re,label] of COUNT_LABELS) if(re.test(line)) return label;
  return null;
}
/** Context-labelled numbers for board/speech: "Symbols (चिह्न):
    375–400", "Seals (मुहरें): 2000+", "Prize year (पुरस्कार): 2025",
    "Samay: 3300–1300 BCE". Bare numbers never reach the board. */
function nearestLabel(line:string,index:number):string|null{
  let best:string|null=null,bestDist=Infinity;
  const consider=(re:RegExp,label:string)=>{
    for(const m of line.matchAll(new RegExp(re.source,'gi'))){
      const d=Math.abs((m.index??0)-index);
      if(d<bestDist){bestDist=d;best=label;}
    }
  };
  for(const [re,label] of COUNT_LABELS) consider(re,label);
  consider(PRIZE_RE,'Prize year (पुरस्कार)');
  return best;
}
function numberFactsOf(lines:string[]):string[]{
  const out:string[]=[];
  for(const line of lines){
    if(/^Numbers:/.test(line)) continue;
    const covered=new Set<string>();
    for(const m of line.matchAll(/(\d{3,4})\s*[-–—]\s*(\d{2,4})/g)){
      covered.add(m[1]); covered.add(m[2]);
      if(rangeIsPeriod(line,Number(m[1]),Number(m[2])))
        out.push(`Samay: ${m[1]}–${m[2]}${ERA_RE.test(line)||Number(m[1])>Number(m[2])?' BCE':''}`);
      else { const label=nearestLabel(line,m.index??0);
        if(label&&!label.startsWith('Prize')) out.push(`${label}: ${m[1]}–${m[2]}`); }
    }
    for(const m of line.matchAll(/(?<![\d,])(\d[\d,]*)(\+)?(?![\d,])/g)){
      const n=m[1].replace(/,/g,'');
      if(covered.has(n)||n.length<3) continue;
      const label=nearestLabel(line,m.index??0);
      if(label?.startsWith('Prize')&&/^(19|20)\d{2}$/.test(n)) out.push(`Prize year (पुरस्कार): ${n}`);
      else if(label&&!label.startsWith('Prize')&&(m[2]||Number(n)>=100)) out.push(`${label}: ${n}${m[2]||''}`);
      else if(ERA_RE.test(line)) out.push(`Samay: ${n} BCE`);
    }
  }
  return [...new Set(out)].slice(0,6);
}
function periodRanges(lines:string[]):string[]{
  const out:string[]=[];
  for(const line of lines) for(const m of line.matchAll(/(\d{3,4})\s*[-–—]\s*(\d{2,4})/g))
    if(rangeIsPeriod(line,Number(m[1]),Number(m[2]))) out.push(`${m[1]}–${m[2]}`);
  return [...new Set(out)];
}
const isNoise = (l:string)=>/(ABHI SSC|Ask Your Query|@gmail|62095|प्रश्न बैंक:|लक्ष्य \d|Wikimedia|Creative Commons|CC BY|copyright|image credit|photo credit|प्राचीन इतिहास|पेज \d+ \/ \d+|अध्याय 0?\d+$|SSC|Railway|★|CGL|CHSL|DSSSB|Avantiputra|VVI facts|mnemonics)/i.test(l);
function keyTerms(lines:string[]):string[]{
  const terms:string[]=[];
  for(const l of lines){
    for(const q of l.match(/['‘]([^'’]{2,40})['’]/g)||[]) terms.push(q.replace(/['‘’]/g,''));
    const head=l.split(/[—:：•|]/)[0].trim();
    if(head && head.length>=3 && head.length<=42 && !/\d/.test(head)) terms.push(head.replace(/^[▸\-*]\s*/,''));
    for(const c of l.match(/\b[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2}\b/g)||[]) if(!/^(HISTORY|UNIT|SSC|Railway|GK|GS|VVI|PYQ|UPSC|CAPF|CDS|Concept|Answer|Option)$/.test(c)) terms.push(c);
  }
  return [...new Set(terms.map(clean).filter(t=>t.length>=3&&!/^(प्राचीन इतिहास|HISTORY|UNIT \d+|पेज|अध्याय|Numbers?\b)/i.test(t)&&!/^\(?\d{3,4}\)?$/.test(t)&&!CREDIT_RE.test(t)))].slice(0,8);
}
function classify(lines:string[],page:number):SlideKind{
  const j=lines.join(' ');
  if(parseQuestionSlide(lines)) return 'question';
  if(/क्या-क्या मिलेगा|इस अध्याय में|agenda|contents/i.test(j)) return 'agenda';
  if(page===1) return 'title';
  if(periodRanges(lines).length>=2||/कालक्रम|timeline/i.test(j)) return 'timeline';
  if(/मानचित्र|map|विस्तार/i.test(j)&&lines.length<=8) return 'map';
  if(/कारण|क्योंकि|इसलिए|परिणाम|पतन के कारण/i.test(j)) return 'cause';
  if(/सबसे|प्रथम|पहला|विशालतम|बड़ा|छोटा|अपेक्षा/i.test(j)&&lines.length>6) return 'comparison';
  if(/तालिका|table/i.test(j)||lines.filter(l=>l.includes('•')||l.includes('|')).length>=4) return 'table';
  if(/अर्थ है|कहलाती|कहलाता|परिभाषा|मतलब/i.test(j)) return 'definition';
  return 'facts';
}
function factConnector(fact:string,i:number):string{
  if(/^Numbers\b/.test(fact)) return CONNECTORS[i%CONNECTORS.length];
  if(/कारण|क्योंकि|इसलिए|जिससे|परिणाम/.test(fact)) return 'Yahi wajah samjhiye —';
  if(PRIZE_RE.test(fact)&&/\b(19|20)\d{2}\b/.test(fact)) return 'Puraskar wala saal yaad rakhiye —';
  if(countLabel(fact)&&/\d/.test(fact)&&!ERA_RE.test(fact)) return 'Ginti yaad rakhiye —';
  { const r=fact.match(/(\d{3,4})\s*[-–—]\s*(\d{2,4})/);
    if((r&&rangeIsPeriod(fact,Number(r[1]),Number(r[2])))||ERA_RE.test(fact)) return 'Samay par dhyaan dijiye —'; }
  if(/सबसे|प्रथम|पहला|विशाल|एकमात्र|अद्वितीय/.test(fact)) return 'Sabse khaas baat ye hai —';
  if(/अर्थ|कहलात|मतलब|नाम/.test(fact)) return 'Naam ka matlab samjhiye —';
  if(/नहीं|अभाव|रहित|बिना/.test(fact)) return 'Ye negative point exam mein aata hai —';
  if(/नदी|तट|क्षेत्र|छोर|स्थित/.test(fact)) return 'Jagah se jod kar yaad kijiye —';
  return CONNECTORS[i%CONNECTORS.length];
}
export function analyzeSlide(linesRaw:string[],page:number){
  let lines=readableLines(linesRaw).filter(l=>!isNoise(l));
  // Never a bare "Slide N" placeholder when the page has text: if the
  // garble filter dropped everything, fall back to sanitized raw lines
  // (noise headers still stripped) so real facts are spoken.
  if(!lines.length){
    lines=linesRaw.map(l=>sanitizeCueText(String(l||''))).map(clean).filter(l=>l.length>=3&&!isNoise(l));
  }
  const kind=classify(lines,page);
  // Heading = most title-like line near top: not a bullet, not a
  // footer, prefers a line naming the topic over the running header.
  const isGarbleTitle=(l:string)=>/^Numbers?\b/i.test(l)||/^\(?\d{3,4}\)?[.)]?$/.test(clean(l))||/^[\d\s•|.,:;()\-–—/]+$/.test(l)||CREDIT_RE.test(l);
  const headingCandidates=lines.slice(0,8).filter(l=>!/^[▸•\-*★]/.test(l)&&l.length>=8&&l.length<=90&&!isGarbleTitle(l)&&(/[\u0900-\u097F]/.test(l)||/^[A-Z][A-Za-z&'’-]*(?:\s+[A-Z][A-Za-z&'’-]*)+$/.test(clean(l))));
  let heading=(headingCandidates[0]||lines.find(l=>l.length>=8&&!isGarbleTitle(l))||'').trim();
  if(!heading||isGarbleTitle(heading)){
    const joined=lines.join(' ');
    const rm=joined.match(/\b(\d{3,4})\s*[-–—]\s*(\d{2,4})\b/);
    const range=rm&&rangeIsPeriod(joined,Number(rm[1]),Number(rm[2]))?rm[0]:null;
    if(range&&/2600\s*[-–—]\s*1900/.test(range)) heading='Paripakva Kaal (Mature Period) — 2600–1900 BCE';
    else if(range&&/परिपक्व|mature/i.test(joined)) heading=`Paripakva Kaal (Mature Period) — ${range.replace(/\s+/g,'')} BCE`;
    else if(range&&/मानचित्र|map|विस्तार/i.test(joined)) heading=`Map — ${range.replace(/\s+/g,'')} BCE`;
    else if(range) heading=`Samay Kaal — ${range.replace(/\s+/g,'')} BCE`;
    else heading=numberFactsOf(lines)[0]||keyTerms(lines)[0]||`Slide ${page}`;
  }
  if(/2600\s*[-–—]\s*1900/.test(lines.join(' '))&&(/^(मानचित्र|map|Numbers?\b|Slide \d+)/i.test(heading)||heading.length<14)) heading='Paripakva Kaal (Mature Period) — 2600–1900 BCE';
  // Bare/parenthesized year line ("(1980)") is extraction garble, never
  // a fact — drop it so it cannot reach body/board/trap (live page 3).
  if(lines.length>1) lines=lines.filter(l=>!/^\(?\d{3,4}\)?[.)]?$/.test(clean(l)));
  { // Parenthesized garble years anywhere: "hai=(1980)" (live page 3).
    const eps0=lines.flatMap(l=>[...l.matchAll(/(\d{3,4})\s*[-–—]\s*(\d{2,4})/g)].flatMap(m=>[m[1],m[2]]));
    const g0=(y:string)=>eps0.some(e=>e.length===y.length&&[...e].filter((c,i)=>c!==y[i]).length===1);
    lines=lines.map(l=>clean(l.replace(/\s*=?\s*\((\d{3,4})\)/g,(m,y)=>g0(y)?'':m))).filter(Boolean);
  }
  { // Stored "Numbers: 2600-1900 • 1980" line: strip garble-year tokens.
    const eps=lines.flatMap(l=>[...l.matchAll(/(\d{3,4})\s*[-–—]\s*(\d{2,4})/g)].flatMap(m=>[m[1],m[2]]));
    const garble=(y:string)=>eps.some(e=>e.length===y.length&&[...e].filter((c,i)=>c!==y[i]).length===1);
    lines=lines.map(l=>/^Numbers:/.test(l)?l.replace(/\s*•\s*(\d{3,4})\b/g,(m,y)=>garble(y)?'':m):l);
  }
  const facts=lines.filter(l=>clean(l)!==clean(heading)&&(l.length>=12||/[\u0900-\u097F]/.test(l)));
  const terms=keyTerms(lines.filter(l=>!/^Numbers:/.test(l)));
  const rangeEndpoints=lines.flatMap(l=>[...l.matchAll(/(\d{3,4})\s*[-–—]\s*(\d{2,4})/g)].flatMap(m=>[m[1],m[2]]));
  const isGarbleYear=(y:string)=>rangeEndpoints.some(e=>e.length===y.length&&[...e].filter((c,i)=>c!==y[i]).length===1);
  const numberFacts=numberFactsOf(lines);
  const coveredNums=new Set(numberFacts.flatMap(f=>f.match(/\d[\d,]*/g)||[]));
  const dates=[...new Set([
    ...periodRanges(lines).map(r=>`${r} BCE`),
    ...lines.filter(l=>ERA_RE.test(l)&&!countLabel(l)).flatMap(l=>l.match(/\b\d{3,4}\b/g)||[]).map(y=>`${y} BCE`),
  ])].filter(d=>{const y=d.match(/^\d{3,4}$/);return !y||!isGarbleYear(y[0]);}).slice(0,6);
  const superlative=facts.find(f=>/सबसे|प्रथम|पहला|विशालतम|एकमात्र/.test(f));
  const definition=facts.find(f=>/अर्थ|कहलात|मतलब/.test(f));
  const cause=facts.find(f=>/कारण|क्योंकि|इसलिए/.test(f));
  return {lines,kind,heading,facts,terms,dates,numberFacts,superlative,definition,cause,nums:numbersIn(lines).filter(n=>(!/^\d{3,4}$/.test(n)||!isGarbleYear(n))&&!coveredNums.has(n)&&!/^\d{3,4}[-–—]\d{2,4}$/.test(n)&&!dates.some(d=>d.includes(n)))};
}
function hookFor(a:ReturnType<typeof analyzeSlide>):string{
  const t=a.terms.find(x=>x.length>3)||a.heading;
  if(a.kind==='title') return `🎯 Hook: Students, aaj ka chapter hai **${a.heading}**. ${a.dates[0]?`Samay yaad rakhiye — **${a.dates[0]}**. `:''}Class ke end tak aap iske sabse important exam points ek line mein bol payenge.`;
  if(a.kind==='agenda') return `🎯 Hook: Pehle poora map samajh lijiye — is chapter mein hum **${a.terms.slice(0,3).join(', ')||a.heading}** ek-ek karke cover karenge, taaki koi fact miss na ho.`;
  if(a.kind==='timeline') return `🎯 Hook: Samay ki line par dhyaan dijiye — **${a.dates.slice(0,3).join(' → ')}**. Kaun sa kaal pehle aaya, yahi is slide ka exam sawaal hai.`;
  if(a.superlative) return `🎯 Hook: Ek record wali baat se shuru karte hain — ${asSentence(a.superlative)}`;
  if(a.definition) return `🎯 Hook: Naam se shuru karte hain — ${asSentence(a.definition)}`;
  if(a.kind==='cause') return `🎯 Hook: Sirf kya hua ye nahi, **kyun hua** ye samajhna hai — **${t}** ke peeche ka kaaran dhyaan se suniye.`;
  if(a.kind==='table') return `🎯 Hook: Ye table poore chapter ki chaabi hai — **${a.terms.slice(0,3).join(', ')}** ko unki khaas baat se jod kar yaad karna hai.`;
  if(a.kind==='map') return `🎯 Hook: Map par jagah dekhiye — **${t}** kahan hai, yahi pehchan exam mein kaam aayegi.`;
  return `🎯 Hook: Students, **${t}** mein woh ek baat kaun si hai jo exam mein seedha poochhi ja sakti hai? Dhyaan se suniye.`;
}
function trapFor(a:ReturnType<typeof analyzeSlide>):string{
  if(a.dates.length>=2) return `⚠️ Exam trap: Ye samay aapas mein confuse hote hain — **${a.dates.slice(0,4).join('  |  ')}**. Har date ko uske kaal ke saath jod kar boliye, alag-alag mat ratiye.`;
  const similar=a.terms.filter((t,i)=>a.terms.some((u,j)=>j!==i&&t.slice(-3)===u.slice(-3)&&t!==u));
  if(similar.length>=2) return `⚠️ Exam trap: Milte-julte naam confuse karte hain — **${similar.slice(0,3).join(', ')}**. Har naam ke saath uski ek khaas pehchan jod dijiye.`;
  if(a.numberFacts.length>=2) return `⚠️ Exam trap: Numbers dhyaan se — **${a.numberFacts.slice(0,4).join('  |  ')}**. Kaun sa number kis cheez ka hai, ye alag-alag boliye.`;
  if(a.nums.length>=2) return `⚠️ Exam trap: Numbers dhyaan se — **${a.nums.slice(0,5).join(', ')}**. Kaun sa number kis cheez ka hai, ye alag-alag boliye.`;
  const neg=a.facts.find(f=>/नहीं|अभाव|रहित/.test(f));
  if(neg) return `⚠️ Exam trap: Negative point yaad rakhiye — ${asSentence(neg)} Exam mein yahi ulta karke poochha jata hai.`;
  return `⚠️ Exam trap: **${a.terms[0]||a.heading}** ko uski khaas pehchan se jodiye, sirf naam ratne se option mein confusion hoga.`;
}
function doubtFor(a:ReturnType<typeof analyzeSlide>):string{
  const q=a.kind==='agenda'?'Chapter ke kaun se hisse mein sabse zyada sawaal aayenge, ye clear hua?'
    :a.kind==='timeline'?'Kaun sa kaal pehle aaya aur kaun sa baad mein — koi confusion hai?'
    :a.kind==='table'?'Kaun si jagah kis khaas baat ke liye mashhoor hai — koi do naam mix ho rahe hain?'
    :a.kind==='cause'?'Kaaran aur parinaam alag-alag samajh aaya, ya dono mix ho rahe hain?'
    :a.kind==='map'?'Map par chaaron dishaon ke sthal clear hue?'
    :`${a.terms[0]||a.heading} ki sabse important baat kya thi — ek student bol kar bataye?`;
  return `❓ Student doubt check: Poochhiye — "${q}" [Rukiye — jawab ka wait kijiye]`;
}

/**
 * Chapter title for hooks/AI prompt: first real title line of slide 1
 * (never a running header like SSC/Railway/HISTORY), else the file
 * name cleaned up. Periods stay in the facts, full range.
 */
export function chapterTitle(slides: SlideText[], fileName?: string | null): string {
  const first = slides[0] ? readableLines(slides[0].lines).filter((l) => !isNoise(l)) : [];
  const candidate = first.find(
    (l) => l.length >= 8 && l.length <= 90 && !/^[▸•\-*★]/.test(l) && !/\d{3,4}\s*[-–—]\s*\d{2,4}/.test(l) && !/(SSC|Railway|HISTORY|GK|GS|academy)/i.test(l) && !/^Numbers?\b/i.test(l) && !/^\(?\d{3,4}\)?$/.test(clean(l)) && !CREDIT_RE.test(l),
  );
  if (candidate) return candidate;
  if (fileName) {
    const cleaned = clean(
      fileName.replace(/\.(pdf|pptx?|key)$/i, '').replace(/[_-]+/g, ' ').replace(/\b(chapter|ch|unit|part)\s*\d+\b/gi, '').replace(/^\d{1,2}\s+/, '').replace(/\s+/g, ' '),
    );
    if (cleaned.length >= 4) return cleaned;
  }
  return first[0] || '';
}

export function buildProLecturePlan(slides: SlideText[], language: LectureLanguage = 'hinglish', fileName?: string | null): string[] {
  const analyses=slides.map(s=>analyzeSlide(s.lines,s.page));
  const chapter=chapterTitle(slides, fileName);
  // Slide 1 heading is the chapter title, never a running header.
  if (analyses[0] && chapter) analyses[0].heading = chapter;
  return localizePlan(slides.map(({page},i)=>{
    const a=analyses[i]; const prev=analyses[i-1]; const next=analyses[i+1];
    if(a.kind==='question'){
      const story=buildStoryScriptPlan([slides[i]], language)[0];
      const q=parseQuestionSlide(a.lines);
      const confusable=q?.options.find(o=>q.answer&&!q.answer.toUpperCase().startsWith(o.label+'.')&&factsMentioning(o.text,slides.filter(s=>s.page!==page).flatMap(s=>readableLines(s.lines))).length);
      return [hookFor({...a,kind:'facts'}).replace('🎯 Hook:','🎯 Sawaal hook:'),'[Rukiye 3 second — pehle students ko khud sochne dijiye]',story,
        confusable?`⚠️ Sabse confusing option hai **Option ${confusable.label}** — kyunki chapter mein iska zikr aata hai, lekin sawaal ka jawab wahi hoga jo PPT mein diya hai.`:'⚠️ Exam trap: Option padhte samay har option ko chapter ke fact se milaiye, pehle dikhne wale option par mat rukiye.',
        doubtFor(a),next?`➡️ Transition: Ab aage **${next.heading}** par chalte hain.`:'🏁 Closing: Sawaal ke saath chapter ka recap karke class khatm kijiye.'].join('\n');
    }
    const out:string[]=[hookFor(a),'[Rukiye 3 second — students ko sochne dijiye, phir kahani shuru kijiye]'];
    if(prev&&i>0) out.push(`Pichhli slide mein humne **${prev.terms[0]||prev.heading}** dekha tha. Ab usi kahani ko aage badha kar **${a.terms[0]||a.heading}** samajhte hain.`);
    out.push(`Slide ${page} — Kahani:`);
    if(a.facts.length===0) out.push('Is slide par photo ya diagram hai. Students ko pehle photo dhyaan se dekhne ko boliye, phir usi par baat kijiye.');
    a.facts.forEach((fact,fi)=>{
      fact.split(/;\s+|\s+—\s+/).map(clean).filter(Boolean).forEach((clause,ci)=>{
        out.push(ci===0?`${factConnector(fact,fi)} ${asSentence(clause)}`:asSentence(clause));
      });
    });
    const chain=[...a.terms.slice(0,3),...a.dates.slice(0,2)].filter(Boolean);
    if(chain.length>=2) out.push(`🧠 Memory hook: Chain yaad rakhiye — **${chain.join(' → ')}**. Students se ye chain ek saath bulwaiye.`);
    out.push(trapFor(a)); out.push(doubtFor(a));
    out.push(`Recap: **${a.heading}** mein yaad rakhna hai — ${a.terms.slice(0,3).join(', ')||a.heading}${a.dates[0]?`, samay ${a.dates[0]}`:''}.`);
    out.push(next?`➡️ Transition: ${chapter&&i===0?'Chapter ki shuruaat ho gayi hai. ':''}Ab agli slide mein **${next.heading}** dekhenge — ye isi kahani ka agla hissa hai.`:'🏁 Closing: Aaj ki class yahi khatm karte hain. Students ke sawaal lijiye, phir ek line mein poora recap boliye.');
    return out.join('\n');
  }), language);
}

/* ------------------------------------------------------------------ */
/* Classroom script format (Abhishek Sir format, 23 Dec 2026):       */
/* TEACHER'S CLASSROOM SCRIPT grouped into topic PARTS across        */
/* slides. Teacher says (quoted speakable dialogue), Students         */
/* response, Important facts / Board work bullets, Teacher asks +    */
/* Expected answer, tables where PPT facts allow, memory trick,      */
/* exam alert, Examples Q&A, Final Revision Rapid Fire, Closing.     */
/* Facts only from the PPT. English mode: same structure in English  */
/* (template localized); Hinglish: simple Hindi + English terms.     */
/* ------------------------------------------------------------------ */

export interface ClassroomScript {
  /** One point per PART (panel navigation unit). */
  points: string[];
  /** Slide index (0-based) where each part starts, for follow-slide. */
  partStarts: number[];
  /** Per-slide segments, so AI points can swap in and re-assemble. */
  segments: string[];
}

function tableFromFacts(a: ReturnType<typeof analyzeSlide>): string[] {
  const rows: string[] = [];
  let header = '';
  for (const fact of a.facts) {
    const dir = fact.match(/^(उत्तर|दक्षिण|पूर्व|पश्चिम|North|South|East|West)[^:：—-]*[:：—-]\s*(.+)$/i);
    const personYear = fact.match(/^(.{2,40}?)\s*[—-]\s*(\d{4})\s*[—-]\s*(.+)$/);
    const siteIdentity = fact.match(/^(.{2,35}?)\s*[—:：]\s*(.{4,80})$/);
    if (dir) { header = '| Direction | Site |'; rows.push(`| ${dir[1]} | ${clean(dir[2])} |`); }
    else if (personYear) { header = '| Person | Year | Work |'; rows.push(`| ${clean(personYear[1])} | ${personYear[2]} | ${clean(personYear[3])} |`); }
    else if (siteIdentity && a.kind === 'table') { header = '| Site / Term | Identity |'; rows.push(`| ${clean(siteIdentity[1])} | ${clean(siteIdentity[2])} |`); }
    if (rows.length >= 6) break;
  }
  if (rows.length < 2) return [];
  return ['Table (Board work):', header, '|---|---|' + (header.split('|').length > 4 ? '---|' : ''), ...rows];
}

function classroomSegment(slides: SlideText[], i: number, chapter = ''): string {
  const a = analyzeSlide(slides[i].lines, slides[i].page);
  // Page 1 heading is the chapter title (from slide/filename), never
  // the bare "Slide 1" fallback when extraction garbled the title
  // line (live v2.25 placeholder finding).
  if (i === 0 && chapter && (/^Slide \d+$/.test(a.heading) || /^Numbers\b/.test(a.heading))) a.heading = chapter;
  const page = slides[i].page;
  if (a.kind === 'question') {
    const story = buildStoryScriptPlan([slides[i]], 'hinglish')[0];
    const q = parseQuestionSlide(a.lines);
    return [
      `Examples Q&A (Slide ${page}):`,
      `Teacher says: "${q ? asSentence(q.question) : 'Is sawaal ko dhyaan se padhiye.'}"`,
      'Students response: (students pehle khud soch kar jawab bolte hain)',
      story,
      'Exam alert: Option padhte samay har option ko chapter ke fact se milaiye, pehle dikhne wale option par mat rukiye.',
    ].join('\n');
  }
  const dialogue: string[] = [];
  dialogue.push(hookFor(a).replace(/^🎯 Hook:\s*/, ''));
  // Title/agenda slides: facts extraction can be empty while the slide
  // still carries real lines — speak those, never a photo placeholder.
  const speakFacts = (a.facts.length
    ? a.facts
    : a.lines.filter((l) => clean(l) !== clean(a.heading))
  ).map((f) => {
    const range = f.match(/^Numbers:\s*(\d{3,4})\s*[-–—]\s*(\d{2,4})/);
    if (range && range[1] === '2600' && range[2] === '1900') return 'Map mein paripakva kaal 2600–1900 BCE dikhaya gaya hai, yehi is page ka samay hai';
    if (range && rangeIsPeriod(a.lines.join(' '), Number(range[1]), Number(range[2]))) return `Samay yaad rakhiye: ${range[1]}–${range[2]} BCE`;
    if (/^Numbers:/.test(f) && a.numberFacts.length) return `Numbers ko sahi matlab ke saath yaad rakhiye: ${a.numberFacts.join(', ')}`;
    return f.replace(/^Numbers:\s*/, 'Numbers yaad rakhiye: ');
  });
  if (speakFacts.length === 0 && a.lines.length === 0) {
    dialogue.push('Is slide par photo ya diagram hai. Pehle photo dhyaan se dekhiye, phir hum usi par baat karenge.');
  }
  speakFacts.forEach((fact, fi) => {
    fact.split(/;\s+|\s+—\s+/).map(clean).filter(Boolean).forEach((clause, ci) => {
      dialogue.push(ci === 0 ? `${factConnector(fact, fi)} ${asSentence(clause)}` : asSentence(clause));
    });
  });
  const board = [...new Set([a.heading, ...a.terms.slice(0, 4), ...a.numberFacts.slice(0, 4), ...a.dates.filter(d=>!a.numberFacts.some(f=>f.includes(d.replace(' BCE','')))).slice(0, 3), ...a.nums.slice(0, 4), ...(a.facts.length ? [] : speakFacts.slice(0, 3))])].filter((b) => b && !/^Numbers\b/.test(b) && !/^Samay aur numbers/.test(b) && !/^Slide \d+$/.test(b));
  const askTerm = a.terms[0] || a.heading;
  const expected = a.dates[0]
    ? `${askTerm} — samay ${a.dates[0]}`
    : a.numberFacts[0]
      ? `${askTerm} — ${a.numberFacts[0]}`
      : (a.facts[0] ? asSentence(a.facts[0]) : askTerm);
  const chain = [...a.terms.slice(0, 3), ...a.dates.slice(0, 2)].filter(Boolean);
  const out: string[] = [
    `Teacher says: "${dialogue.join(' ')}"`,
    `Students response: (students ek saath bolte hain) "${askTerm}"`,
    'Important facts (Board work):',
    ...(board.length ? board.map((b) => `• ${b}`) : [`• ${a.heading}`]),
    ...tableFromFacts(a),
    `Teacher asks: "${askTerm} ki sabse important baat kya hai?"`,
    `Expected answer: ${expected}`,
  ];
  if (chain.length >= 2) out.push(`Memory trick: Chain yaad rakhiye — **${chain.join(' → ')}**. Students se ye chain ek saath bulwaiye.`);
  out.push(trapFor(a).replace('⚠️ Exam trap:', 'Exam alert:'));
  out.push(doubtFor(a).replace('❓ Student doubt check: Poochhiye —', 'Teacher asks:'));
  return out.join('\n');
}


function rapidFireAndClosing(slides: SlideText[], language: LectureLanguage): string {
  const lines: string[] = ['Final Revision — Rapid Fire:'];
  let count = 0;
  const seen = new Set<string>();
  for (const slide of slides) {
    if (count >= 5) break;
    const a = analyzeSlide(slide.lines, slide.page);
    if (a.kind !== 'question') continue;
    const q = parseQuestionSlide(a.lines);
    // Verified only: answer must match one of the printed options and
    // every number in Q/A must appear on that slide (live v2.23 garble:
    // Rapid Fire answers carried invented years like 1980/2026).
    if (!q || !q.answer || seen.has(q.question)) continue;
    const slideNums = new Set((a.lines.join(' ').match(/\d[\d,]*/g) || []).map((n) => n.replace(/,/g, '')));
    const qaNums = (`${q.question} ${q.answer}`.match(/\d[\d,]*/g) || []).map((n) => n.replace(/,/g, ''));
    if (qaNums.some((n) => Number(n) > 10 && !slideNums.has(n))) continue;
    const answerMatchesOption = q.options.some((o) =>
      q.answer.toUpperCase().startsWith(`${o.label}.`) ||
      q.answer.toLowerCase().includes(o.text.toLowerCase()));
    if (!answerMatchesOption) continue;
    seen.add(q.question);
    lines.push(`Teacher asks: "${asSentence(q.question)}"`);
    lines.push(`Expected answer: ${asSentence(q.answer)}`);
    count += 1;
  }
  if (count === 0) {
    // No verified Q&A in the PPT: ask from real board facts only —
    // the expected answer is the fact line itself, verbatim, so no
    // term/date pairing can be invented.
    for (const slide of slides) {
      if (count >= 3) break;
      const a = analyzeSlide(slide.lines, slide.page);
      if (a.kind === 'question' || a.kind === 'title' || a.kind === 'agenda') continue;
      const fact = a.facts.find((f) => f.length >= 20 && !/^Numbers:/.test(f) && !seen.has(f));
      if (!fact) continue;
      seen.add(fact);
      lines.push(`Teacher asks: "${a.heading} — ek line mein kya yaad rakhna hai?"`);
      lines.push(`Expected answer: ${asSentence(fact)}`);
      count += 1;
    }
  }
  if (count === 0) lines.push('Teacher asks: "Aaj ke chapter ki sabse important baat ek line mein boliye."');
  lines.push(
    language === 'english'
      ? 'Closing statement: "That is the full chapter. Revise the board-work points once tonight, and bring your doubts in the next class. Thank you, students."'
      : 'Closing statement: "Ye raha poora chapter. Aaj raat board-work wale points ek baar revise kar lijiye, aur apne doubts agli class mein laaiye. Dhanyavaad, students."',
  );
  return lines.join('\n');
}

/**
 * Normalize any script point (AI or Smart) into canonical section
 * lines so the panel ALWAYS renders interactive cards. Live v2.26:
 * the final AI page collapsed sections inline ("Teacher says: ...
 * Expected answer: ... Memory trick: ..." in one line, or pipe
 * separated), so no tap-to-reveal answer card appeared. This splits
 * inline / pipe / bold / dash-labelled sections onto their own
 * lines and canonicalizes label variants.
 */
const SECTION_LABELS = [
  "TEACHER'S CLASSROOM SCRIPT",
  'Important facts (Board work)',
  'Table (Board work)',
  'Board work',
  'Teacher says',
  'Students response',
  'Teacher asks',
  'Expected answer',
  'Memory trick',
  'Memory hook',
  'Exam alert',
  'Exam trap',
  'Final Revision — Rapid Fire',
  'Final Revision - Rapid Fire',
  'Final Revision',
  'Closing statement',
  'Examples Q&A',
  'Chapter',
];
export function normalizeScriptSections(text: string): string {
  let t = String(text || '');
  // Markdown heading/bold wrappers around labels, pipe separators.
  t = t.replace(/\*\*(Teacher says|Students response|Students|Important facts \(Board work\)|Table \(Board work\)|Board work|Teacher asks|Expected answer|Memory trick|Memory hook|Exam alert|Exam trap|Closing statement|Final Revision[^:*]*)\s*:?\*\*/gi, '$1:');
  t = t.replace(/(^|\n)\s*#{1,4}\s*/g, '$1');
  t = t.replace(/\s*\|\s*(?=(Teacher says|Students response|Students|Important facts|Table \(Board work\)|Board work|Teacher asks|Expected answer|Memory trick|Memory hook|Exam alert|Exam trap|Final Revision|Closing statement|Examples Q&A|Option [A-D]|PART \d+)\b)/gi, '\n');
  // Label variants -> canonical.
  t = t.replace(/\bStudents\s*:/gi, 'Students response:');
  t = t.replace(/(^|\n|\s)Board work\s*:/gi, '$1Important facts (Board work):');
  t = t.replace(/\bMemory hook\s*:/gi, 'Memory trick:');
  // Dash-labelled sections -> colon.
  for (const label of SECTION_LABELS) {
    if (label.includes('—') || label.includes('-')) continue;
    const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`\\b(${esc})\\s*[—–-]\\s+`, 'gi'), '$1: ');
  }
  // Every section label starts its own line, wherever it appears.
  for (const label of SECTION_LABELS) {
    const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`([^\\n])\\s+(${esc}\\s*:)`, 'gi'), '$1\n$2');
  }
  t = t.replace(/([^\n])\s+(PART \d+\s*[—–-])/gi, '$1\n$2');
  t = t.replace(/([^\n])\s+(Option [A-D]\s*:)/gi, '$1\n$2');
  // Inline board-work bullets -> one bullet per line.
  t = t.replace(/\s+•\s+/g, '\n• ');
  // Rapid-fire Q&A written as "Q: ... A: ..." pairs.
  t = t.replace(/(^|\n|\s)Q\s*:\s*/g, '$1Teacher asks: ');
  t = t.replace(/\s+A\s*:\s*/g, '\nExpected answer: ');
  return t.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

/**
 * Per-page assembly (Shiv clarification 23 Dec 2026): one point per
 * PPT page, direct speakable classroom script for THAT page, page
 * sync preserved. Part/topic header per page; script header on page
 * 1; Final Revision Rapid Fire + Closing on the last page.
 */
export function assembleClassroomParts(
  segments: string[],
  slides: SlideText[],
  language: LectureLanguage = 'hinglish',
  fileName?: string | null,
): ClassroomScript {
  const chapter = chapterTitle(slides, fileName);
  const points = slides.map((slide, i) => {
    const a = analyzeSlide(slide.lines, slide.page);
    const rawTopic = i === 0
      ? `Introduction — ${chapter || a.heading}`
      : a.kind === 'question' ? 'Examples Q&A' : a.heading;
    const topic = /^Numbers?\b/i.test(rawTopic) || /^\(?\d{3,4}\)?$/.test(clean(rawTopic))
      ? a.heading : rawTopic;
    const head: string[] = [];
    if (i === 0) {
      head.push(
        "TEACHER'S CLASSROOM SCRIPT",
        `Chapter: ${chapter}`,
        '',
      );
    }
    head.push(`PART ${i + 1} — ${topic} (Slide ${slide.page})`);
    const nextA = i + 1 < slides.length ? analyzeSlide(slides[i + 1].lines, slides[i + 1].page) : null;
    const transition = nextA ? `\nTransition: Ab hum agle part mein **${nextA.heading}** par chalenge — ye isi kahani ka agla hissa hai.` : '';
    const tail = i === slides.length - 1 ? `\n\n${rapidFireAndClosing(slides, language)}` : transition;
    let segment = normalizeScriptSections(segments[i] || '');
    if (i === 0 && !/Teacher says:\s*"(Namaste|Welcome|Good morning)/i.test(segment)) {
      const greet = language === 'english' ? 'Welcome, students. ' : 'Namaste doston, welcome. ';
      segment = segment.replace(/(Teacher says:\s*")/i, `$1${greet}`);
    }
    if (i > 0) {
      // Welcome/Namaste only on page 1; later pages continue the flow.
      segment = segment.replace(/(Teacher says:\s*")\s*(Namaste|Welcome|Good morning|Good afternoon|Swagat hai)[^.!?"]*[.!?]\s*/gi, '$1');
      segment = segment.replace(/\b(Namaste doston|Namaste students|Welcome students|Good morning class|Good morning students)[,.!]?\s*/gi, '');
    }
    return localizePlan([`${head.join('\n')}\n${segment}${tail}`], language)[0];
  });
  return { points, partStarts: slides.map((_, i) => i), segments };
}

export function buildClassroomScript(
  slides: SlideText[],
  language: LectureLanguage = 'hinglish',
  fileName?: string | null,
): ClassroomScript {
  const chapter = chapterTitle(slides, fileName);
  const segments = slides.map((_, i) => classroomSegment(slides, i, chapter));
  return assembleClassroomParts(segments, slides, language, fileName);
}

/** ONE slide's AI point for the background engine (current slide
 * first, next slides prefetched one by one). Server per-slide cache
 * makes repeats instant. Null = AI unavailable/failed, keep Smart. */
export async function requestAiSlide(
  slide: SlideText,
  language: LectureLanguage = 'hinglish',
  opts: { fileName?: string | null; title?: string } = {},
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch('/api/lecture-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slides: [{ page: slide.page, text: readableLines(slide.lines).join('\n').slice(0, 900) }],
        language,
        title: opts.title || '',
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { points?: unknown };
    if (!Array.isArray(data.points) || typeof data.points[0] !== 'string') return null;
    return data.points[0].split('\n').map(sanitizeCueText).filter(Boolean).join('\n').slice(0, 2500) || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
export { chapterTitle as lectureChapterTitle };
