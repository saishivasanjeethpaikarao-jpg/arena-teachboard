// AI lecture plan providers. Keys live ONLY in server env (Railway
// Variables), never in browser, code, repo, or chat.
// Primary: Groq. Fallback: Nvidia NIM. Legacy single-provider env
// (TEACHBOARD_AI_*) still works. No key anywhere -> caller returns
// 501 and the client uses the intelligent deterministic Smart Plan.
//
// 23 Dec 2026 live finding: one call for a whole deck fails on real
// decks. Groq free tier is 8000 tokens/minute, so a 27-slide request
// (prompt + requested output) returns HTTP 413, and Nvidia's default
// thinking spent the whole max_tokens budget on reasoning, returning
// empty content. Fix: small batches (<=3 slides, <=2400 chars of slide
// text), low/no reasoning, per-batch provider fallback, single-slide
// retry, robust JSON parsing. Error logs carry category only — never
// keys, never slide content.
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

const SYSTEM = (n, language = 'hinglish') =>
  `You write a PRO teacher lecture script with real understanding of the chapter. Return JSON only: {"points":["..."]}. Exactly ${n} points, one per slide in order. Each point: multi-line word-by-word speakable script ${language === 'english' ? 'in simple ENGLISH ONLY (translate the teaching script into English; keep proper names, dates, numbers exact; no Hindi/Hinglish words)' : 'in simple Hindi (Roman or Devanagari matching slide) mixed with slide terms (Hinglish)'}. Structure per point: hook from the slide's actual most important fact (never generic), [Pause] cue in the chosen language, short kahani covering EVERY fact on that slide only, memory hook from actual names/dates as a chain, exam trap from confusable dates/names/numbers, student doubt question, recap with key names, transition naming the next slide. Mark 2-3 emphasis words with **word**. Question slides: question, all four options, correct answer ONLY if slide gives it else say answer not given in PPT never guess, explanation for all four options only from chapter facts, mark most confusable option. NEVER invent facts, examples, dates or names not in slide text. Each point 800-1400 characters; do not write short points.`;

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

async function callProvider(provider, batch, fetchFn, language) {
  const slideText = batch
    .map((s) => `Slide ${Number(s?.page) || '?'}:\n${String(s?.text || '').slice(0, 900)}`)
    .join('\n\n');
  const body = {
    model: provider.model,
    temperature: 0.3,
    // Reasoning tokens count inside max_tokens on both providers;
    // keep reasoning minimal and budget ~650 output tokens per slide.
    max_tokens: Math.min(2800, 500 + batch.length * 700),
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM(batch.length, language) },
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
  const timeout = setTimeout(() => controller.abort(), 60000);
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
    if (!res.ok) throw new LectureAiError(`http_${res.status}`, provider.name);
    let data;
    try { data = await res.json(); } catch { throw new LectureAiError('response_json', provider.name); }
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === 'length' && !choice?.message?.content) {
      throw new LectureAiError('truncated_empty', provider.name);
    }
    return parsePoints(choice?.message?.content, batch.length, provider.name);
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
    if (current.length && (current.length >= 3 || chars + len > 2400)) {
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
 * Chunked generation: each batch tries Groq then Nvidia; a provider
 * that returns 413/429 (rate/size limit) is skipped for the rest of
 * the request; a failed multi-slide batch retries slide by slide.
 * All-or-nothing: any slide without an AI point throws, so the client
 * falls back to the honestly-labelled Smart Plan instead of mixing.
 */
export async function generateAiLecturePlan({ slides, language = 'hinglish', env = process.env, fetchFn = fetch, log = console }) {
  const providers = lectureAiProviders(env);
  if (!providers.length) return null;
  const lang = language === 'english' ? 'english' : 'hinglish';
  const exhausted = new Set();
  const usedProviders = [];

  async function runBatch(batch) {
    let lastError = null;
    for (const provider of providers) {
      if (exhausted.has(provider.name)) continue;
      try {
        const points = await callProvider(provider, batch, fetchFn, lang);
        if (!usedProviders.includes(provider.name)) usedProviders.push(provider.name);
        return points;
      } catch (err) {
        lastError = err;
        const category = err?.category || 'unknown';
        log.warn?.(`[lecture-ai] provider=${provider.name} category=${category} slides=${batch.map((s) => s?.page).join(',')}`);
        if (category === 'http_413' || category === 'http_429') exhausted.add(provider.name);
      }
    }
    if (batch.length > 1) {
      const points = [];
      for (const slide of batch) points.push(...await runBatch([slide]));
      return points;
    }
    throw lastError || new Error('AI lecture plan providers failed');
  }

  const points = [];
  for (const batch of batchSlides(slides)) {
    points.push(...await runBatch(batch));
  }
  return { points, provider: usedProviders.join('+'), providers: usedProviders };
}
