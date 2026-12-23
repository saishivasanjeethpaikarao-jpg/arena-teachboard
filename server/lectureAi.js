// AI lecture plan: arrange PPT facts into classroom structure. Nothing
// more. Everything is already in the PPT — the AI only arranges it into
// Teacher says / Students response / Board work / Teacher asks /
// Expected answer / Memory trick / Exam alert, page by page.
// Single fast pass (Shiv, 23 Dec 2026): no over-validation, no retry
// loops, no single-slide retries — those caused slow, low aiCount.
// v2.34.1 minimal guard only: a point with an invented big/decimal
// number, wrong language, or credit words is dropped alone (Smart
// stays, no extra provider call, batch mates still land). Live
// slide 15 invented 375-400 thickness + years 2000/2025 in English
// on a symbols slide when the guard was fully removed.
// A batch tries each provider once; a failed batch keeps Smart Plan
// for those pages (honestly labelled) and landed pages accumulate in
// the per-slide cache across opens.
// Keys live ONLY in server env (Railway Variables), never in browser,
// code, repo, or chat. Primary Groq, fallback Nvidia NIM.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Unchanged on purpose: cached pages from v2.33 stay valid and count
// accumulates instead of restarting.
export const LECTURE_AI_CACHE_VERSION = 'v11-lean-prompt-2026-12-23';
const BATCH_TIMEOUT_MS = 18000;
const WORKERS = 4;
// One Groq call at a time (free-tier TPM), two Nvidia. Starts paced
// lightly so Groq does not 429 on burst.
const PROVIDER_SLOTS = { groq: 1, legacy: 1, nvidia: 2 };
const PACE_MS = { groq: 3000, legacy: 3000, nvidia: 400 };
const BUDGET_MS = 120000;
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;

const slideCache = new Map(); // key -> {point, provider, at}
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
    } catch { /* best-effort */ }
  }, 500);
  cacheSaveTimer.unref?.();
}
export function clearLectureAiCache() { slideCache.clear(); }
export function lectureAiCacheSize() { return slideCache.size; }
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
    name: 'groq', apiKey: env.TEACHBOARD_GROQ_API_KEY,
    baseUrl: (env.TEACHBOARD_GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    model: env.TEACHBOARD_GROQ_MODEL || 'openai/gpt-oss-120b',
  });
  if (env.TEACHBOARD_NVIDIA_API_KEY) providers.push({
    name: 'nvidia', apiKey: env.TEACHBOARD_NVIDIA_API_KEY,
    baseUrl: (env.TEACHBOARD_NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, ''),
    model: env.TEACHBOARD_NVIDIA_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  });
  if (env.TEACHBOARD_AI_API_KEY) providers.push({
    name: 'legacy', apiKey: env.TEACHBOARD_AI_API_KEY,
    baseUrl: (env.TEACHBOARD_AI_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    model: env.TEACHBOARD_AI_MODEL || 'openai/gpt-oss-120b',
  });
  return providers;
}

// Lean prompt: arrange only. Shorter prompt = fewer input tokens =
// fewer Groq TPM 429s = faster.
const SYSTEM = (n, language = 'hinglish', title = '') =>
  `Arrange the PPT slide facts into a teacher classroom script. Return JSON only: {"points":["..."]}, exactly ${n} points, one per slide in order.${title ? ` Chapter: "${title}".` : ''} Use ONLY facts from each slide — add nothing new, no invented names/dates/numbers/examples, copy numbers with their exact unit and full date ranges. Never use headers/footers (SSC, Railway, GK, academy name, page numbers) or image credits as facts. Language: ${language === 'english' ? 'simple English only' : 'simple Hinglish (mostly Roman Hindi, slide terms in English)'}. Each point, labels each on its own line: Teacher says: "..." direct speakable dialogue covering every fact on the slide in order; Students response: ...; Important facts (Board work): bullets (small table if facts form rows); Teacher asks: "..."; Expected answer: ...; Memory trick: ...; Exam alert: ...; transition to next slide. Question slides: question, all four options, answer only if the slide gives it (else say answer not given in PPT), explain all four options. Greeting only on slide 1. Each point 500-800 characters.`;

class LectureAiError extends Error {
  constructor(category, provider) {
    super(`lecture-ai ${provider} ${category}`);
    this.category = category;
    this.provider = provider;
  }
}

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

// Image credits are not facts — strip them from the input so the AI
// never sees them (live page 2: Avantiputra/Wikimedia spoken as fact).
const CREDIT_RE = /(wikimedia|creative\s*commons|cc\s*by(?:-sa)?|copyright|image\s*credit|photo\s*credit|picture\s*credit|avantiputra|©)/i;
export function stripSlideCredits(text) {
  return String(text || '')
    .split('\n').flatMap((line) => line.split('|'))
    .map((seg) => seg.trim())
    .filter((seg) => seg && !CREDIT_RE.test(seg))
    .join('\n');
}

// --- Minimal fact/language guard (v2.34.1) ---------------------------
// Cheap string checks only, no extra provider call: a failing point
// is dropped, its batch mates land, Smart stays on that page and the
// background engine retries it on the next open.
const HINGLISH_MARKERS = new Set(('hai hain ka ki ke mein aur yeh aaj hum aap doston bachcho baccho samjhenge samajh dekhiye dhyaan yaad matlab kyunki isliye bhi tha thi the raha rahi karke wala wali phir pehle baad saath bina hota hoti hua hui gaya gayi karte karna chahiye boliye suniye sochiye dekho rakho rakhenge milega milta').split(' '));
function normalizeDigits(text) {
  return String(text || '')
    .replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)))
    .replace(/(\d),(\d)/g, '$1$2');
}
function numberTokens(text) {
  return normalizeDigits(text).match(/\d+(?:\.\d+)?/g) || [];
}
function slideNumberSet(text) {
  const set = new Set();
  const tokens = numberTokens(text);
  for (const t of tokens) {
    set.add(t);
    if (t.includes('.')) t.split('.').forEach((part) => set.add(part));
  }
  // Year-range shorthand: slide "1853-73" also allows "1873".
  const years = tokens.filter((t) => /^\d{4}$/.test(t)).map(Number);
  for (const t of tokens) {
    if (/^\d{1,2}$/.test(t)) for (const y of years) set.add(String(Math.floor(y / 100) * 100 + Number(t)));
  }
  return set;
}
export function pointGuardReason(point, slideText, language = 'hinglish', page = 0) {
  const text = String(point || '');
  if (CREDIT_RE.test(text)) return 'credit';
  const allowed = slideNumberSet(slideText);
  if (page) { allowed.add(String(page)); allowed.add(String(page + 1)); }
  for (const t of numberTokens(text)) {
    // Small integers are structural (options, counts, steps, ratios).
    if (!t.includes('.') && Number(t) < 100) continue;
    if (!allowed.has(t)) return `invented_number_${t}`;
  }
  const says = (text.match(/Teacher says:?([\s\S]*?)(?:Students response|Important facts|Board work|Teacher asks|$)/i)?.[1] || text);
  const devanagari = (says.match(/[\u0900-\u097F]/g) || []).length;
  const words = says.toLowerCase().match(/[a-z]+/g) || [];
  const hindiWords = words.filter((w) => HINGLISH_MARKERS.has(w)).length;
  if (language === 'english') {
    if (devanagari > 20 || hindiWords >= 5) return 'language_english';
  } else if (devanagari < 5 && hindiWords < 3) {
    return 'language_hinglish';
  }
  return null;
}

async function callProvider(provider, batch, fetchFn, language, title) {
  const slideText = batch
    .map((s) => `Slide ${Number(s?.page) || '?'}:\n${String(s?.text || '').slice(0, 700)}`)
    .join('\n\n');
  const body = {
    model: provider.model,
    temperature: 0.3,
    max_tokens: Math.min(1100, 250 + batch.length * 280),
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
  if (provider.name === 'nvidia') body.chat_template_kwargs = { enable_thinking: false };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BATCH_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    let res;
    try {
      res = await fetchFn(`${provider.baseUrl}/chat/completions`, {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const e = new LectureAiError(err?.name === 'AbortError' ? 'timeout' : 'network', provider.name);
      e.ms = Date.now() - startedAt;
      throw e;
    }
    if (!res.ok) {
      const err = new LectureAiError(`http_${res.status}`, provider.name);
      err.ms = Date.now() - startedAt;
      const ra = Number(res.headers?.get?.('retry-after'));
      if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = Math.min(ra * 1000, 60000);
      try {
        const bodyText = typeof res.text === 'function' ? await res.text() : '';
        const parsed = JSON.parse(bodyText || '{}');
        const detail = String(parsed?.error?.code || parsed?.error?.type || parsed?.error?.message || bodyText || '')
          .replace(/[^\w .:\/-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        if (detail) err.detail = detail;
      } catch { /* category log still fires */ }
      throw err;
    }
    let data;
    try { data = await res.json(); } catch { throw new LectureAiError('response_json', provider.name); }
    const points = parsePoints(data?.choices?.[0]?.message?.content, batch.length, provider.name);
    return { points, ms: Date.now() - startedAt, usage: data?.usage || null };
  } finally {
    clearTimeout(timeout);
  }
}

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
 * Single fast pass. Cached pages return instantly; missing pages are
 * batched (3/batch), batches run in parallel across providers, each
 * batch tries each provider once. No validation rejection, no retry
 * pass. Failed pages stay null (client keeps Smart, honestly
 * labelled); landed pages cache for the next open.
 * onProgress({done,total,updates}) — done is monotonic AI pages landed.
 */
export async function generateAiLecturePlan({ slides: rawSlides, language = 'hinglish', title = '', env = process.env, fetchFn = fetch, log = console, onProgress = null, paceMs = null, budgetMs = BUDGET_MS }) {
  const startedAt = Date.now();
  const providers = lectureAiProviders(env);
  if (!providers.length) return null;
  const slides = rawSlides.map((s) => ({ ...s, text: stripSlideCredits(s?.text) }));
  const lang = language === 'english' ? 'english' : 'hinglish';
  const total = slides.length;
  const points = new Array(total).fill(null);
  const usedProviders = [];
  const stats = { cacheHits: 0, providerCalls: 0, rateLimited: 0, guarded: 0, calls: [] };
  const deadline = startedAt + budgetMs;
  const landed = new Set();
  const emit = (updates) => {
    for (const u of updates) if (u.point) landed.add(u.index);
    try { onProgress?.({ done: landed.size, total, updates }); } catch { /* best-effort */ }
  };

  const missing = [];
  const cachedUpdates = [];
  slides.forEach((slide, i) => {
    const key = slideCacheKey(slide, lang);
    let hit = slideCache.get(key);
    if (hit && pointGuardReason(hit.point, slide.text, lang, slide.page)) {
      slideCache.delete(key); hit = null; // bad cached point never served again
    }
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
    stats.ms = Date.now() - startedAt;
    return { points, provider: usedProviders.join('+'), providers: usedProviders, aiCount: total, total, cached: true, stats };
  }

  // Per-provider slot semaphore + light pacing. Nothing else queues.
  const slots = new Map(); // name -> {active, waiters[]}
  const lastStartAt = new Map();
  async function withProviderSlot(provider, fn) {
    const limit = PROVIDER_SLOTS[provider.name] ?? 1;
    let s = slots.get(provider.name);
    if (!s) { s = { active: 0, waiters: [] }; slots.set(provider.name, s); }
    if (s.active >= limit) await new Promise((r) => s.waiters.push(r));
    s.active += 1;
    try {
      const pace = paceMs !== null ? paceMs : (PACE_MS[provider.name] ?? 1000);
      const wait = (lastStartAt.get(provider.name) || 0) + pace - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastStartAt.set(provider.name, Date.now());
      stats.providerCalls += 1;
      return await fn();
    } finally {
      s.active -= 1;
      s.waiters.shift()?.();
    }
  }

  async function runBatch(items, rotationStart) {
    const batch = items.map((it) => it.slide);
    // Least-loaded provider first (blind rotation queued most batches
    // behind Groq's single slot while Nvidia sat idle).
    const load = (pr) => { const sl = slots.get(pr.name); return ((sl?.active || 0) + (sl?.waiters.length || 0)) / (PROVIDER_SLOTS[pr.name] ?? 1); };
    const order = [...providers].sort((a, b) => load(a) - load(b) || ((providers.indexOf(a) - rotationStart + providers.length) % providers.length) - ((providers.indexOf(b) - rotationStart + providers.length) % providers.length));
    for (const provider of order) {
      if (Date.now() > deadline) break;
      try {
        const { points: pts, ms, usage } = await withProviderSlot(provider, () =>
          callProvider(provider, batch, fetchFn, lang, title));
        if (!usedProviders.includes(provider.name)) usedProviders.push(provider.name);
        const call = { provider: provider.name, model: provider.model, slides: batch.map((s) => s?.page), ms, ok: true,
          promptTokens: usage?.prompt_tokens ?? null, completionTokens: usage?.completion_tokens ?? null };
        stats.calls.push(call);
        log.warn?.(`[lecture-ai] ok provider=${provider.name} model=${provider.model} slides=${call.slides.join(',')} ms=${ms} promptTokens=${call.promptTokens} completionTokens=${call.completionTokens}`);
        emit(items.map((it, k) => {
          const reason = pointGuardReason(pts[k], it.slide.text, lang, it.slide.page);
          if (reason) {
            stats.guarded += 1;
            log.warn?.(`[lecture-ai] guard drop slide=${it.slide.page} reason=${reason} provider=${provider.name}`);
            return { index: it.index, point: null };
          }
          points[it.index] = pts[k];
          slideCache.set(it.key, { point: pts[k], provider: provider.name, at: Date.now() });
          return { index: it.index, point: pts[k] };
        }));
        persistCache();
        return true;
      } catch (err) {
        const category = err?.category || 'unknown';
        if (category === 'http_429') stats.rateLimited += 1;
        const call = { provider: provider.name, model: provider.model, slides: batch.map((s) => s?.page),
          ms: err?.ms ?? null, ok: false, category, detail: err?.detail || '', retryAfterMs: err?.retryAfterMs || 0 };
        stats.calls.push(call);
        log.warn?.(`[lecture-ai] fail provider=${provider.name} model=${provider.model} category=${category} detail=${JSON.stringify(call.detail)} retryAfterMs=${call.retryAfterMs} ms=${call.ms} slides=${call.slides.join(',')}`);
        // fall through to the other provider once — no retry loop
      }
    }
    emit(items.map((it) => ({ index: it.index, point: null })));
    return false;
  }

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

  let nextBatch = 0;
  async function worker() {
    while (nextBatch < batches.length && Date.now() <= deadline) {
      const bi = nextBatch;
      nextBatch += 1;
      await runBatch(batches[bi], bi);
    }
  }
  await Promise.all(Array.from({ length: Math.min(WORKERS, batches.length) }, worker));

  const aiCount = points.filter(Boolean).length;
  stats.ms = Date.now() - startedAt;
  log.warn?.(`[lecture-ai] done aiCount=${aiCount}/${total} ms=${stats.ms} cacheHits=${stats.cacheHits} calls=${stats.providerCalls} rateLimited=${stats.rateLimited} guarded=${stats.guarded}`);
  return { points, provider: usedProviders.join('+'), providers: usedProviders, aiCount, total, stats };
}
