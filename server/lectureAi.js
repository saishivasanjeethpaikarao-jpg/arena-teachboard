// AI lecture plan providers. Keys live ONLY in server env (Railway
// Variables), never in browser, code, repo, or chat.
// Primary: Groq. Fallback: Nvidia NIM. Legacy single-provider env
// (TEACHBOARD_AI_*) still works. No key anywhere -> caller returns
// 501 and the client uses the intelligent deterministic Smart Plan.
//
// 23 Dec 2026 v2.22: large decks (27 slides) took >4-5 min sequential
// and fell back all-or-nothing. Now: batches run in parallel (limited
// concurrency), providers rotate per batch (Groq/Nvidia share load,
// respecting Groq free-tier TPM), per-batch timeout, failed batch
// retries other provider then single slides, per-slide cache, and
// progress callbacks so the client shows AI points as batches land
// (partial AI + Smart for the rest, honestly labelled) instead of a
// long all-or-nothing wait. Target <90s for 27 slides.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LECTURE_AI_CACHE_VERSION = 'v11-lean-prompt-2026-12-23';
const BATCH_TIMEOUT_MS = 20000;
const SINGLE_TIMEOUT_MS = 15000;
// Sequential pacing (v2.32, live v2.31: 7/27 in 4min): max ONE call in
// flight per provider (2 providers = max 2 total), starts paced per
// provider. Firing 4 parallel batches tripped 429 on both providers,
// retries multiplied calls, and both got marked exhausted.
const CONCURRENCY = 2;
const PACE_MS = { groq: 7000, legacy: 7000, nvidia: 1500 };
const BUDGET_MS = 165000;
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;

// Per-slide cache: key includes cache version + language + slide text
// + next-slide heading (transition context). Bumping
// LECTURE_AI_CACHE_VERSION invalidates every old cached point.
const slideCache = new Map(); // key -> {point, provider, at}
// Persisted cache (v2.33): in-memory-only cache was wiped on every
// deploy/restart, so landed AI pages never accumulated across opens
// (live v2.32: aiCount back to 4/27). Disk file survives restarts;
// client-side aiPoints accumulation survives deploys.
const CACHE_FILE = process.env.TEACHBOARD_AI_CACHE_FILE ||
  join(dirname(fileURLToPath(import.meta.url)), 'data', 'lecture-ai-cache.json');
try {
  const saved = JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
  for (const [k, v] of Object.entries(saved || {})) {
    if (v?.point && Date.now() - (v.at || 0) < CACHE_TTL_MS) slideCache.set(k, v);
  }
} catch { /* no cache file yet */ }
let cacheSaveTimer = null;
function persistCache() {
  if (cacheSaveTimer) return;
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    try {
      mkdirSync(dirname(CACHE_FILE), { recursive: true });
      writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(slideCache)));
    } catch { /* cache persistence is best-effort */ }
  }, 500);
  cacheSaveTimer.unref?.();
}
export function clearLectureAiCache() { slideCache.clear(); }
export function lectureAiCacheSize() { return slideCache.size; }
/** Normalized key text: extraction whitespace/line-break jitter between
 * opens must not change the key (cache never accumulated). */
export function normalizeSlideTextForCache(text) {
  return String(text || '').normalize('NFC')
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
    .join('\n').slice(0, 900);
}
function slideCacheKey(slide, language) {
  return createHash('sha256')
    .update(`${LECTURE_AI_CACHE_VERSION}\n${language}\n${normalizeSlideTextForCache(slide?.text)}`)
    .digest('hex');
}

export function lectureAiProviders(env = process.env) {
  const providers = [];
  if (env.TEACHBOARD_GROQ_API_KEY) providers.push({
    name: 'groq',
    apiKey: env.TEACHBOARD_GROQ_API_KEY,
    baseUrl: (env.TEACHBOARD_GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    model: env.TEACHBOARD_GROQ_MODEL || 'openai/gpt-oss-120b',
  });
  if (env.TEACHBOARD_NVIDIA_API_KEY) providers.push({
    name: 'nvidia',
    apiKey: env.TEACHBOARD_NVIDIA_API_KEY,
    baseUrl: (env.TEACHBOARD_NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, ''),
    model: env.TEACHBOARD_NVIDIA_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  if (env.TEACHBOARD_AI_API_KEY) providers.push({
    name: 'legacy',
    apiKey: env.TEACHBOARD_AI_API_KEY,
    baseUrl: (env.TEACHBOARD_AI_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    model: env.TEACHBOARD_AI_MODEL || 'openai/gpt-oss-120b',
  });
  return providers;
}

const SYSTEM = (n, language = 'hinglish', title = '') =>
  `You write a PRO teacher lecture script with real understanding of the chapter. Return JSON only: {"points":["..."]}. Exactly ${n} points, one per slide in order.${title ? ` Chapter title is "${title}" — use exactly this as the chapter name; NEVER use running headers/footers (SSC, Railway, GK, GS, HISTORY, page numbers, academy name) as the chapter or topic name.` : ' NEVER use running headers/footers (SSC, Railway, GK, GS, HISTORY, page numbers, academy name) as the chapter or topic name.'} Each point: multi-line word-by-word speakable script ${language === 'english'
    ? 'in simple ENGLISH ONLY. Every single word must be English: no Hindi, no Hinglish, no Devanagari script (transliterate names into English letters). NEVER start with a Hindi/Hinglish greeting — forbidden words include Namaste, Chaliye, Aaj, Dhyaan, Samjhiye, Boliye, Kijiye, Kahani, Sawaal, Jawab. Start directly in English, e.g. "Students, today we study..."'
    : 'in simple Hindi (Roman or Devanagari matching slide) mixed with slide terms (Hinglish). HINGLISH STRICT: Teacher says dialogue must be mostly Roman Hindi (hai, hain, ka, ki, mein, aaj, hum, ye, is, par, se, ko, aur) with only slide terms in English — a full-English Teacher says section is invalid'}. Format per point is a TEACHER'S CLASSROOM SCRIPT for THAT slide/page only, direct speakable lines in this exact structure: 'Teacher says: "..."' quoted dialogue covering EVERY fact on that slide in order (hook first), 'Students response: ...', 'Important facts (Board work):' with bullet lines, a small table only if the slide facts form person-year-work / direction-site / site-identity rows, 'Teacher asks: "..."', 'Expected answer: ...', 'Memory trick: ...' chain from actual names/dates, 'Exam alert: ...' from confusable dates/names/numbers, transition naming the next slide. Question slides: 'Examples Q&A' with question, all four options, answer and option explanations in the same Teacher says / Teacher asks / Expected answer structure. Mark 2-3 emphasis words with **word**. Dates/periods: copy the FULL range exactly as on the slide (e.g. 3300-1300 BCE, never just 3300). UNITS: copy every number together with its EXACT unit from the slide and never change its meaning — an area stays an area (e.g. 12.5 lakh sq km is the civilisation's AREA/extent, NEVER a duration like 12.5 thousand years), a duration stays a duration, a length stays a length. Never convert lakh/crore/thousand/million into another scale and never attach a different unit to a slide number. If the slide gives an extent/area figure, state it as extent/area in Teacher says AND Board work. Put EACH section label on its OWN line exactly as: Teacher says: / Students response: / Important facts (Board work): / Teacher asks: / Expected answer: / Memory trick: / Exam alert: — never run sections together in one line or separate them with | pipes. Question slides: question, all four options, correct answer ONLY if slide gives it else say answer not given in PPT never guess, explanation for all four options only from chapter facts, mark most confusable option. NEVER invent facts, examples, characters, scenes, analogies, dates or names not in slide text — storytelling means connecting the slide's own facts in order, adding nothing new. Every factual claim must come from the slide text given. STRICT: never mention any class, grade, standard, subject name (geography, history, science), exam or board name (SSC, Railway, UPSC, board exam) unless those exact words appear in the slide text. Every number, year and date in your point must be copied from the slide text — never write a number that is not on the slide. If a fact is not on the slide, omit it; do not complete it from your own knowledge. Each point 500-800 characters. IMAGE CREDITS ARE NOT FACTS: never mention Wikimedia, Creative Commons, CC BY, copyright, image/photo credit or credit-author names (e.g. Avantiputra), and never invent a person/personality or their role from a picture credit. GREETING RULE: welcome/Namaste/good morning ONLY on slide 1; on every later slide continue the flow directly with the topic, no greeting, no re-introduction.`;

class LectureAiError extends Error {
  constructor(category, provider) {
    super(`lecture-ai ${provider} ${category}`);
    this.category = category;
    this.provider = provider;
  }
}

/** Robust JSON extraction: code fences, prose around JSON, top-level
 * array, or points as objects with text/script fields. */
export function parsePoints(content, slideCount, providerName) {
  const raw = String(content || '').trim();
  if (!raw) throw new LectureAiError('empty_content', providerName);
  const unfenced = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed = null;
  for (const candidate of [unfenced, unfenced.slice(unfenced.indexOf('{'), unfenced.lastIndexOf('}') + 1),
    unfenced.slice(unfenced.indexOf('['), unfenced.lastIndexOf(']') + 1)]) {
    if (!candidate) continue;
    try { parsed = JSON.parse(candidate); break; } catch { /* try next */ }
  }
  if (!parsed) throw new LectureAiError('json_parse', providerName);
  const list = Array.isArray(parsed) ? parsed : parsed.points;
  if (!Array.isArray(list)) throw new LectureAiError('json_shape', providerName);
  const points = list.map((p) =>
    String(typeof p === 'string' ? p : p?.text || p?.script || p?.point || '').trim().slice(0, 2500));
  if (points.length !== slideCount) throw new LectureAiError(`count_mismatch_${points.length}_of_${slideCount}`, providerName);
  if (points.some((p) => !p)) throw new LectureAiError('empty_point', providerName);
  return points;
}


/** Image-credit noise (live page 2: AI spoke "Avantiputra important
 * personality, Wikimedia Commons Creative Commons copyright" — a
 * picture credit treated as a fact). Credits are stripped from the
 * payload before prompt/cache/validation, and any point still
 * mentioning them (or inventing a personality) is rejected. */
const CREDIT_RE = /(wikimedia|creative\s*commons|cc\s*by(?:-sa)?|copyright|image\s*credit|photo\s*credit|picture\s*credit|avantiputra|©)/i;
export function stripSlideCredits(text) {
  return String(text || '')
    .split('\n')
    .flatMap((line) => line.split('|'))
    .map((seg) => seg.trim())
    .filter((seg) => seg && !CREDIT_RE.test(seg))
    .join('\n');
}
const PERSONALITY_CLAIM = /\b(personality|important person|vyaktitva|mahatvapurna vyakti)\b/i;
// v2.29: personality alone is NOT invented (discovery slides legitimately
// call Daya Ram Sahni an important person). Only a personality claim tied
// to a picture/credit context is the live page-2 error; credit names
// themselves stay hard-rejected by CREDIT_RE.
const CREDIT_CONTEXT = /(wikimedia|creative\s*commons|copyright|credit|photo|picture|image|tasveer|tasvir)/i;
const GREETING_RE = /\b(namaste|welcome|good morning|good afternoon|swagat hai|aapka swagat)\b/i;

const HINGLISH_MARKERS = /\b(namaste|chaliye|dhyaan|samjhiye|samjhaiye|boliye|kijiye|kahani|sawaal|jawab|aaj hum|yaad rakhiye|dekhiye|suniye|poochhiye)\b/i;
/** English mode must contain no Hinglish greeting/template words and
 * no Devanagari script. A violating point is rejected so the batch
 * retries on the other provider / single slide. */
const HINDI_WORDS = new Set('hai hain tha thi the ka ki ke ko mein me aaj hum ye yah is us par se aur doston chaliye dekhiye samjhiye yaad rakhiye boliye kijiye kahani sawaal jawab dhyaan namaste chapter slide samay baat hota hoti karte karna gaya gayi raha rahi ab phir bhi nahi kya kaun kahan kaise kyun ek do sab har baad saath liye dwara jo jisme jahan jab tab agar lekin kyunki isliye matlab yani wala wali hoga hogi honge karenge padhenge samjhenge dekhenge seekhenge samajh andar baare purani purana naya bada badi chhota kuchh shaamil hissa hisse taraf pehle dusra teesra chautha dhyaan suniye poochhiye bataiye sochiye maan lijiye dhanyavaad swagat shuru khatm aage peeche upar neeche beech bina liye'.split(' '));
export function validatePointLanguage(point, language) {
  if (language === 'english') {
    if (/[\u0900-\u097F]/.test(point)) return false;
    if (HINGLISH_MARKERS.test(point)) return false;
    return true;
  }
  // Hinglish selected but Teacher says came back full English
  // (live page 3). v2.29 loosened: v2.28 threshold (8 Hindi words AND
  // 8% ratio, dialogue regex that missed **Teacher says:** / label
  // variants so board-work English diluted the ratio) rejected most
  // valid Hinglish points -> retry burst -> 429 -> aiCount 3/27.
  // Now: robust label extraction, wider Hindi vocabulary, 5 words / 4%.
  // A genuinely full-English dialogue still has ~0 Hindi function words.
  const text = String(point).replace(/\*\*/g, '');
  const m = text.match(/Teacher says[^:\n]*:\s*"?([\s\S]*?)(?=\nStudents response:|\nImportant facts|\nTeacher asks:|$)/i);
  const dialogue = (m ? m[1] : text).trim();
  if (dialogue.length < 140) return true;
  const devanagari = (dialogue.match(/[\u0900-\u097F]/g) || []).length;
  if (devanagari >= 10) return true;
  const words = dialogue.toLowerCase().match(/[a-z]+/g) || [];
  const hindi = words.filter((w) => HINDI_WORDS.has(w)).length;
  return hindi >= 5 && hindi / Math.max(words.length, 1) >= 0.04;
}

const INVENTED_LABELS = /\b(class|grade|standard)\s*\d+\b|\b(geography|history|science|mathematics|social science)\s+(class|chapter|lesson|subject)\b|\b(SSC|Railway|UPSC|CHSL|CGL|board exam|competitive exam)\b/i;
/** Reject points that invent labels or numbers not on the slide
 * (live v2.23: AI invented Class 6 / geography / exam names and
 * garbled years). Numbers <= 10 are allowed (option counts, pauses);
 * every larger number must appear in the slide text or title. */
export function validatePointFacts(point, slideText, title = '', page = 0) {
  if (CREDIT_RE.test(point)) return false;
  if (PERSONALITY_CLAIM.test(point) && CREDIT_CONTEXT.test(point) && !PERSONALITY_CLAIM.test(slideText || '')) return false;
  // Greeting repeat = greeting at the START of Teacher says on page >1.
  // A stray 'welcome' later (transition/answer) is not a re-greeting;
  // v2.28 rejected whole points for it anywhere in the text.
  if (page > 1) {
    const head = String(point).replace(/\*\*/g, '').match(/Teacher says[^:\n]*:\s*"?([\s\S]{0,200})/i);
    const opening = (head ? head[1] : String(point)).trim();
    if (/^(students|doston|bachcho|children|class)?[\s,!.\-]*(namaste|welcome|good morning|good afternoon|swagat hai|aapka swagat)\b/i.test(opening)) return false;
  }
  const source = `${title} ${slideText || ''}`;
  const label = point.match(INVENTED_LABELS);
  if (label && !source.toLowerCase().includes(label[0].toLowerCase().replace(/\s+/g, ' '))) {
    // Allow the bare word when the slide itself uses it (e.g. SSC header
    // was stripped client-side, so slide text normally has no exam name).
    const word = label[0].split(/\s+/)[0].toLowerCase();
    if (!source.toLowerCase().includes(word)) return false;
    if (/class|grade|standard/i.test(label[0])) return false;
  }
  const sourceNums = new Set((source.match(/\d[\d,.]*/g) || []).flatMap((n) => {
    const clean = n.replace(/,/g, '').replace(/\.$/, '');
    return [clean, ...clean.split('.')];
  }));
  // Structural numbers are not invented facts: slide/part numbers,
  // option counts, board-work numbering, percentages of the lesson.
  const structural = new Set(['11','12','13','14','15','16','17','18','19','20','21','22','23','24','25','26','27','28','29','30','40','50','60','90','100']);
  if (page) { structural.add(String(page)); structural.add(String(page + 1)); }
  for (const raw of point.match(/\d[\d,.]*/g) || []) {
    const n = raw.replace(/,/g, '').replace(/\.$/, '');
    if (Number(n) <= 10) continue;
    if (structural.has(n)) continue;
    if (sourceNums.has(n)) continue;
    // Decimal/range parts copied from the slide (12.5, 3300-1300).
    if (n.split('.').every((part) => sourceNums.has(part))) continue;
    return false;
  }
  return true;
}

/* Unit-aware validation (live v2.26: AI turned the slide's AREA
 * "12.5 lakh sq km" into a DURATION "12.5 thousand years" and the
 * extent vanished — the digit check passed because 12.5 was on the
 * slide). A number keeps the dimension the slide gave it: area stays
 * area, duration stays duration, length stays length. Also, a slide
 * area/extent figure must still appear in the point AS area. */
const UNIT_DIMENSIONS = [
  ['area', /(sq\.?\s*km|square\s*(km|kilomet\w*)|वर्ग\s*(किमी|किलोमीटर)|sqkm)/i],
  ['duration', /(thousand\s+years?|haza+r\s+saal|years?|yrs?|saal|varsh|वर्ष|साल)/i],
  ['length', /(kilomet\w*|\bkm\b|metres?|meters?|मी\.|मीटर)/i],
  ['population', /(people|population|logon|लोग|जनसंख्या)/i],
];
function numberDimensions(text) {
  // [{num, dim|null, scale}] for every number, dimension read from
  // the few words right after it (unit follows the number in EN/HI).
  const out = [];
  const re = /\d[\d,.]*/g;
  let m;
  while ((m = re.exec(text || ''))) {
    const num = m[0].replace(/,/g, '').replace(/\.$/, '');
    const after = String(text).slice(m.index + m[0].length, m.index + m[0].length + 42);
    const scale = (after.match(/^\s*(lakh|crore|thousand|million|haza+r|लाख|करोड़|हज़ार|हजार)\b/i) || [])[1]?.toLowerCase() || '';
    let dim = null;
    for (const [name, rx] of UNIT_DIMENSIONS) {
      const hit = after.match(rx);
      if (hit && hit.index <= 26) { dim = name; break; }
    }
    out.push({ num, dim, scale });
  }
  return out;
}
export function validatePointUnits(point, slideText) {
  const source = numberDimensions(slideText || '');
  const byNum = new Map();
  for (const s of source) {
    if (!byNum.has(s.num)) byNum.set(s.num, []);
    byNum.get(s.num).push(s);
  }
  for (const p of numberDimensions(point)) {
    const srcs = byNum.get(p.num);
    if (!srcs) continue; // invented-number check handles absence
    const srcDims = new Set(srcs.map((s) => s.dim).filter(Boolean));
    // Same digits, different dimension = unit misuse (area->years).
    if (p.dim && srcDims.size && !srcDims.has(p.dim)) return false;
    // Scale word changed (lakh -> thousand) on a dimensioned fact.
    const srcScales = new Set(srcs.map((s) => s.scale).filter(Boolean));
    if (p.scale && srcScales.size && !srcScales.has(p.scale)) return false;
  }
  // Extent must not vanish: every slide area figure must appear in
  // the point still labelled as area.
  const pointDims = numberDimensions(point);
  for (const s of source) {
    if (s.dim !== 'area') continue;
    if (!pointDims.some((p) => p.num === s.num && p.dim === 'area')) return false;
  }
  return true;
}

/** Why a point was rejected, category only (no content) — logged so
 * a validation regression is diagnosable from server logs instead of
 * guessing (v2.28 aiCount 3/27 had no reason breakdown). */
export function pointRejectionReason(point, slideText, language, title = '', page = 0) {
  if (!validatePointLanguage(point, language)) return language === 'english' ? 'language_english' : 'language_hinglish';
  if (CREDIT_RE.test(point)) return 'credit';
  if (!validatePointFacts(point, slideText, title, page)) return 'facts';
  if (!validatePointUnits(point, slideText)) return 'units';
  return null;
}

async function callProvider(provider, batch, fetchFn, language, title, timeoutMs) {
  const slideText = batch
    .map((s) => `Slide ${Number(s?.page) || '?'}:\n${String(s?.text || '').slice(0, 700)}`)
    .join('\n\n');
  const body = {
    model: provider.model,
    temperature: 0.3,
    // Reasoning tokens count inside max_tokens on both providers;
    // keep reasoning minimal and budget ~500 output tokens per slide.
    max_tokens: Math.min(1700, 300 + batch.length * 420),
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM(batch.length, language, title) },
      { role: 'user', content: slideText },
    ],
  };
  if (provider.name === 'groq' || provider.name === 'legacy') {
    body.reasoning_effort = 'low';
    body.include_reasoning = false;
  }
  if (provider.name === 'nvidia') {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await fetchFn(`${provider.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new LectureAiError(err?.name === 'AbortError' ? 'timeout' : 'network', provider.name);
    }
    if (!res.ok) {
      const err = new LectureAiError(`http_${res.status}`, provider.name);
      const ra = Number(res.headers?.get?.('retry-after'));
      if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = Math.min(ra * 1000, 60000);
      // Actual provider error (code/message only, sanitized, no key):
      // category-only logs could not distinguish TPM 429 vs quota vs
      // model errors when aiCount collapsed live.
      try {
        const bodyText = typeof res.text === 'function' ? await res.text() : '';
        const parsed = JSON.parse(bodyText || '{}');
        const detail = String(parsed?.error?.code || parsed?.error?.type || parsed?.error?.message || bodyText || '')
          .replace(/[^\w .:\/-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        if (detail) err.detail = detail;
      } catch { /* body unreadable: category log still fires */ }
      throw err;
    }
    let data;
    try { data = await res.json(); } catch { throw new LectureAiError('response_json', provider.name); }
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === 'length' && !choice?.message?.content) {
      throw new LectureAiError('truncated_empty', provider.name);
    }
    const points = parsePoints(choice?.message?.content, batch.length, provider.name);
    // Per-point validation: one bad point must not reject the whole
    // batch (live v2.24 Hinglish: strict validation discarded most
    // pages). Valid points are kept; invalid ones retry elsewhere.
    const reasons = points.map((p, k) =>
      pointRejectionReason(p, batch[k]?.text, language, title, Number(batch[k]?.page) || 0));
    return { pts: points.map((p, k) => (reasons[k] ? null : p)), reasons };
  } finally {
    clearTimeout(timeout);
  }
}

/** Batches small enough for Groq's 8000 TPM free tier per request. */
export function batchSlides(slides) {
  const batches = [];
  let current = [];
  let chars = 0;
  for (const slide of slides) {
    const len = String(slide?.text || '').slice(0, 900).length;
    if (current.length && (current.length >= 3 || chars + len > 1800)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(slide);
    chars += len;
  }
  if (current.length) batches.push(current);
  return batches;
}

/**
 * Parallel chunked generation with provider rotation and partial
 * results. Returns { points, provider, providers, aiCount, total }
 * where points[i] is the AI point or null when that slide could not
 * be generated (client keeps its Smart Plan point there, labelled
 * honestly). Returns null only when no provider is configured.
 * onProgress({done,total,updates:[{index,point}]}) fires as batches
 * land so the client can show AI points progressively.
 */
export async function generateAiLecturePlan({ slides: rawSlides, language = 'hinglish', title = '', env = process.env, fetchFn = fetch, log = console, onProgress = null, concurrency = CONCURRENCY, paceMs = null, budgetMs = BUDGET_MS }) {
  const startedAt = Date.now();
  const providers = lectureAiProviders(env);
  if (!providers.length) return null;
  const slides = rawSlides.map((s) => ({ ...s, text: stripSlideCredits(s?.text) }));
  const lang = language === 'english' ? 'english' : 'hinglish';
  const total = slides.length;
  const points = new Array(total).fill(null);
  const usedProviders = [];
  const exhausted = new Set(); const cooldownUntil = new Map();
  const stats = { cacheHits: 0, providerCalls: 0, rateLimited: 0 }; const bump=(k)=>{stats[k]=(stats[k]||0)+1};
  const deadline = startedAt + budgetMs;
  const overBudget = () => Date.now() > deadline;
  // Progress = AI pages landed so far. Failures/retry emits must NOT
  // inflate then reset it (live: progress jumped then restarted).
  const landed = new Set();
  const emit = (updates) => {
    for (const u of updates) if (u.point) landed.add(u.index);
    try { onProgress?.({ done: landed.size, total, updates }); } catch { /* progress is best-effort */ }
  };

  // Per-slide cache first: cached slides complete instantly.
  const missing = [];
  const cachedUpdates = [];
  slides.forEach((slide, i) => {
    const key = slideCacheKey(slide, lang);
    const hit = slideCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      points[i] = hit.point; stats.cacheHits += 1;
      if (!usedProviders.includes(hit.provider)) usedProviders.push(hit.provider);
      cachedUpdates.push({ index: i, point: hit.point });
    } else {
      missing.push({ slide, index: i, key });
    }
  });
  log.warn?.(`[lecture-ai] start total=${total} cacheHits=${stats.cacheHits} cacheSize=${slideCache.size} missing=${missing.length} providers=${providers.map((p) => p.name + ':' + p.model).join(',')}`);
  if (cachedUpdates.length) emit(cachedUpdates);
  if (!missing.length) {
    return { points, provider: usedProviders.join('+'), providers: usedProviders, aiCount: total, total, cached: true };
  }

  // Per-provider sequential queue + pacing: one call in flight per
  // provider, minimum gap between call STARTS. Invalid-point singles
  // and retries go through the same queue, so they can never burst.
  const providerQueues = new Map(); // name -> promise chain
  const lastStartAt = new Map();
  function enqueueProviderCall(provider, fn) {
    const prev = providerQueues.get(provider.name) || Promise.resolve();
    const run = prev.then(async () => {
      const pace = paceMs !== null ? paceMs : (PACE_MS[provider.name] ?? 2000);
      const wait = (lastStartAt.get(provider.name) || 0) + pace - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastStartAt.set(provider.name, Date.now());
      stats.providerCalls += 1;
      return fn();
    });
    providerQueues.set(provider.name, run.catch(() => {}));
    return run;
  }

  async function runBatch(items, rotationStart, emitFailure = true) {
    // items: [{slide,index,key}] — try providers in rotation order.
    const batch = items.map((it) => it.slide);
    const order = providers.map((_, k) => providers[(rotationStart + k) % providers.length]);
    let lastError = null;
    for (const provider of order) {
      if (exhausted.has(provider.name)) continue;
      const coolWait = (cooldownUntil.get(provider.name) || 0) - Date.now();
      if (coolWait > 0) {
        if (overBudget() || coolWait > 30000) continue;
        await new Promise((r) => setTimeout(r, coolWait));
      }
      try {
        const { pts, reasons } = await enqueueProviderCall(provider, () => callProvider(provider, batch, fetchFn, lang, title, items.length > 1 ? BATCH_TIMEOUT_MS : SINGLE_TIMEOUT_MS));
        const valid = items.filter((it, k) => pts[k]);
        if (!valid.length) throw new LectureAiError('all_points_invalid', provider.name);
        if (!usedProviders.includes(provider.name)) usedProviders.push(provider.name);
        const updates = valid.map((it) => {
          const pt = pts[items.indexOf(it)];
          points[it.index] = pt;
          slideCache.set(it.key, { point: pt, provider: provider.name, at: Date.now() }); persistCache();
          return { index: it.index, point: pt };
        });
        emit(updates);
        const invalid = items.filter((it, k) => !pts[k]);
        if (invalid.length) {
          bump('point_invalid'); log.warn?.(`[lecture-ai] provider=${provider.name} category=point_invalid slides=${invalid.map((it) => it.slide?.page).join(',')} reasons=${invalid.map((it) => reasons[items.indexOf(it)]).join(',')}`);
          // Retry only the invalid pages, single, rotated provider.
          for (let k = 0; k < invalid.length; k++) {
            if (overBudget()) break;
            await runBatch([invalid[k]], rotationStart + k + 1, emitFailure);
          }
        }
        return true;
      } catch (err) {
        lastError = err;
        const category = err?.category || 'unknown';
        bump(`${provider.name}:${category}`);
        log.warn?.(`[lecture-ai] provider=${provider.name} model=${provider.model} category=${category} detail=${JSON.stringify(err?.detail || '')} retryAfterMs=${err?.retryAfterMs || 0} slides=${batch.map((s) => s?.page).join(',')}`);
        if (category === 'http_413') exhausted.add(provider.name);
        if (category === 'http_429') {
          stats.rateLimited += 1;
          // Cooldown, not permanent exhaustion: paced queue + Retry-After
          // (default 15s for Groq TPM refill) then this provider is usable
          // again in the retry pass. No immediate in-loop sleep/retry burst.
          cooldownUntil.set(provider.name, Date.now() + (err.retryAfterMs || 15000));
        }
      }
    }
    if (items.length > 1) {
      // Retry slide by slide, in parallel, rotated providers.
      let any = false;
      for (let k = 0; k < items.length; k++) {
        if (overBudget()) break;
        if (await runBatch([items[k]], rotationStart + k + 1, emitFailure)) any = true;
      }
      return any;
    }
    // Single slide failed on every provider: leave null (partial).
    if (emitFailure) emit([{ index: items[0].index, point: null }]);
    return false;
  }

  // Group missing slides into batches (consecutive where possible).
  const batches = [];
  {
    let current = [];
    let chars = 0;
    for (const item of missing) {
      const len = String(item.slide?.text || '').slice(0, 900).length;
      if (current.length && (current.length >= 3 || chars + len > 1800)) {
        batches.push(current);
        current = [];
        chars = 0;
      }
      current.push(item);
      chars += len;
    }
    if (current.length) batches.push(current);
  }

  // Limited-concurrency worker pool over batches.
  let nextBatch = 0;
  async function worker() {
    while (nextBatch < batches.length && !overBudget()) {
      const bi = nextBatch;
      nextBatch += 1;
      await runBatch(batches[bi], bi, false);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, providers.length, batches.length) }, worker));

  // ONE retry pass for failed pages: sequential per provider through
  // the paced queue, after cooldowns expire. (v2.31 second+third
  // passes at concurrency 4/3 re-tripped limits and stretched to 4min;
  // budget caps total time and partial AI returns honestly.)
  const failed = missing.filter((it) => !points[it.index]);
  if (failed.length && !overBudget()) {
    log.warn?.(`[lecture-ai] retry pass: ${failed.length} failed page(s)`);
    const coolWait = Math.max(0, Math.min(20000,
      Math.max(...providers.map((pr) => (cooldownUntil.get(pr.name) || 0) - Date.now()), 0)));
    if (coolWait > 0 && !overBudget()) await new Promise((r) => setTimeout(r, coolWait));
    exhausted.clear();
    let nextFailed = 0;
    async function retryWorker() {
      while (nextFailed < failed.length && !overBudget()) {
        const fi = nextFailed;
        nextFailed += 1;
        await runBatch([failed[fi]], fi + 1, false);
      }
    }
    await Promise.all(Array.from({ length: Math.min(providers.length, failed.length) }, retryWorker));
    const stillFailed = failed.filter((it) => !points[it.index]);
    if (stillFailed.length) emit(stillFailed.map((it) => ({ index: it.index, point: null })));
  } else if (failed.length) {
    emit(failed.map((it) => ({ index: it.index, point: null })));
  }

  const aiCount = points.filter(Boolean).length;
  stats.ms = Date.now() - startedAt;
  log.warn?.(`[lecture-ai] done aiCount=${aiCount}/${total} ms=${stats.ms} cacheHits=${stats.cacheHits} calls=${stats.providerCalls} rateLimited=${stats.rateLimited} exhausted=${[...exhausted].join(',') || 'none'} stats=${JSON.stringify(stats)}`);
  return { points, provider: usedProviders.join('+'), providers: usedProviders, aiCount, total, stats };
}
