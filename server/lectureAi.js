// AI lecture plan providers. Keys live ONLY in server env (Railway
// Variables), never in browser, code, repo, or chat.
// Primary: Groq. Fallback: Nvidia NIM. Legacy single-provider env
// (TEACHBOARD_AI_*) still works. No key anywhere -> caller returns
// 501 and the client uses the intelligent deterministic Smart Plan.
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
  `You write a PRO teacher lecture script with real understanding of the chapter. Return JSON only: {"points":["..."]}. Exactly ${n} points, one per slide in order. Each point is a multi-line word-by-word speakable script ${language === 'english' ? 'in simple ENGLISH ONLY (translate the teaching script into English; keep proper names, dates and numbers exact; do not use Hindi or Hinglish words)' : 'in simple Hindi (Roman or Devanagari matching slide) mixed with slide terms (Hinglish)'}. Understand slide type (title, agenda, timeline, table, question, map, definition, cause-effect, comparison) and connect previous and next slide context into one chapter story arc. Structure: hook from the slide's actual most important fact (never generic), [Pause] cue in the chosen language, short kahani covering EVERY fact on that slide only, memory hook built from actual names/dates as a chain, exam trap from confusable dates/names/numbers on the slide, student doubt question about the likely confusion, recap with key names, transition naming the next slide. Mark 2-3 emphasis words per slide with **word**. Question slides: question, all four options, correct answer ONLY if slide gives it else say answer not given in PPT never guess, explanation for all four options only from chapter facts, mark the most confusable option. NEVER invent facts, examples, dates or names not in slide text. Each point under 1800 characters.`;

async function callProvider(provider, slideText, slideCount, fetchFn, language) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetchFn(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.3,
        max_tokens: Math.min(16000, Math.max(800, slideCount * 450)),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM(slideCount, language) },
          { role: 'user', content: slideText },
        ],
      }),
    });
    if (!res.ok) throw new Error(`provider ${provider.name} HTTP ${res.status}`);
    const data = await res.json();
    const parsed = JSON.parse(data?.choices?.[0]?.message?.content || '{}');
    const points = Array.isArray(parsed.points)
      ? parsed.points.map((p) => String(p).trim().slice(0, 2500))
      : [];
    if (points.length !== slideCount || points.some((p) => !p)) {
      throw new Error(`provider ${provider.name} slide count mismatch`);
    }
    return points;
  } finally {
    clearTimeout(timeout);
  }
}

/** Try Groq, then Nvidia NIM, then legacy. Returns {points, provider} or null. */
export async function generateAiLecturePlan({ slides, language = 'hinglish', env = process.env, fetchFn = fetch }) {
  const providers = lectureAiProviders(env);
  if (!providers.length) return null;
  const slideText = slides
    .map((s) => `Slide ${Number(s?.page) || '?'}:\n${String(s?.text || '').slice(0, 900)}`)
    .join('\n\n')
    .slice(0, 60000);
  let lastError = null;
  for (const provider of providers) {
    try {
      const points = await callProvider(provider, slideText, slides.length, fetchFn, language === 'english' ? 'english' : 'hinglish');
      return { points, provider: provider.name, model: provider.model };
    } catch (err) {
      lastError = err; // fall through to next provider
    }
  }
  throw lastError || new Error('AI lecture plan providers failed');
}
