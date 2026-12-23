// v2.34 simple single pass: AI only arranges PPT facts into structure.
// No over-validation, no retry loops. Batch tries each provider once.
import { generateAiLecturePlan, lectureAiProviders, batchSlides, parsePoints, stripSlideCredits, clearLectureAiCache, LECTURE_AI_CACHE_VERSION, pointGuardReason } from '../server/lectureAi.js';
const env = { TEACHBOARD_GROQ_API_KEY: 'test-groq', TEACHBOARD_NVIDIA_API_KEY: 'test-nvidia' };
console.log('providers', lectureAiProviders(env).map((p) => p.name + ':' + p.model).join(' -> '), 'cache', LECTURE_AI_CACHE_VERSION);
const quiet = { warn: () => {} };
const ok = (points) => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ points }) } }], usage: { prompt_tokens: 100, completion_tokens: 200 } }) });
const fail = (status) => ({ ok: false, status, headers: { get: () => '1' }, text: async () => JSON.stringify({ error: { message: 'rate limited test' } }), json: async () => ({}) });
function assert(cond, msg) { if (!cond) { console.error('FAIL', msg); process.exit(1); } }
const batchN = (opts) => (JSON.parse(opts.body).messages[1].content.match(/^Slide /gm) || []).length;

// Provider fallback once, no retry loop
clearLectureAiCache();
{
  let groq = 0, nvidia = 0;
  const slides = [{ page: 1, text: 'Harappa 1921' }, { page: 2, text: 'Mohenjodaro 1922' }];
  const mock = async (url, opts) => url.includes('groq.com') ? (groq++, fail(429)) : (nvidia++, ok(['Teacher says: "Doston, aaj hum is slide ko samjhenge aur yaad rakhenge."', 'Teacher says: "Doston, aaj hum is slide ko samjhenge aur yaad rakhenge."']));
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0 });
  assert(r.aiCount === 2 && groq === 1 && nvidia === 1, `fallback groq=${groq} nvidia=${nvidia}`);
  assert(r.stats.calls.length === 2 && r.stats.calls[0].category === 'http_429' && r.stats.calls[1].ok && r.stats.calls[1].promptTokens === 100, 'actual provider call logs in stats');
  console.log('PASS groq 429 -> nvidia once, actual call logs (ms/category/tokens) in stats');
}
assert(await generateAiLecturePlan({ slides: [{ page: 1, text: 'x' }], env: {}, fetchFn: async () => fail(500), log: quiet }) === null, 'no key');
console.log('PASS no key -> null');

// Points accepted as arranged — no validation rejection/retry
clearLectureAiCache();
{
  let calls = 0;
  const slides = [{ page: 1, text: 'Harappa 1921' }];
  const mock = async () => { calls++; return ok(['Teacher says: "Doston, aaj hum Harappa 1921 ko samjhenge aur yaad rakhenge."']); };
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0 });
  assert(r.aiCount === 1 && calls === 1, `single pass calls=${calls}`);
  console.log('PASS single pass: 1 call, clean point accepted, no validation retry');
}

// 27 slides fast parallel + monotonic progress + cache accumulation
clearLectureAiCache();
{
  const slides = Array.from({ length: 27 }, (_, i) => ({ page: i + 1, text: `Indus fact ${i + 1} ` + 'fact '.repeat(120) }));
  assert(batchSlides(slides).every((b) => b.length <= 3), 'batch size');
  let groqCalls = 0, nvidiaCalls = 0;
  const progress = [];
  const mock = async (url, opts) => {
    if (url.includes('groq.com')) groqCalls++; else nvidiaCalls++;
    await new Promise((r) => setTimeout(r, 200));
    return ok(Array.from({ length: batchN(opts) }, () => 'Teacher says: "Doston, aaj hum is slide ko samjhenge aur yaad rakhenge."'));
  };
  const t0 = Date.now();
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0, onProgress: (p) => progress.push(p.done) });
  const elapsed = Date.now() - t0;
  assert(r.aiCount === 27, `27 aiCount=${r.aiCount}`);
  assert(groqCalls > 0 && nvidiaCalls > 0, 'rotation');
  assert(elapsed < 1400, `fast parallel ${elapsed}ms`);
  assert(progress.every((v, i) => i === 0 || v >= progress[i - 1]) && progress[progress.length - 1] === 27, `monotonic ${progress}`);
  console.log(`PASS 27 slides single pass: ${elapsed}ms groq=${groqCalls} nvidia=${nvidiaCalls} progress=${progress.join(',')}`);
  let calls2 = 0;
  const r2 = await generateAiLecturePlan({ slides, env, fetchFn: async () => { calls2++; return fail(500); }, log: quiet, paceMs: 0 });
  assert(r2.aiCount === 27 && calls2 === 0 && r2.stats.cacheHits === 27, 'cache accumulation');
  console.log('PASS cache: second 27-slide call 0 provider calls, 27 cache hits');
}

// Partial: failed batch keeps Smart (null), rest AI, no singles retry
clearLectureAiCache();
{
  let calls = 0;
  const slides = Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: i === 4 ? 'POISON slide' : `fact ${i}` }));
  const mock = async (url, opts) => {
    calls++;
    if (JSON.parse(opts.body).messages[1].content.includes('POISON')) return fail(500);
    return ok(Array.from({ length: batchN(opts) }, () => 'Teacher says: "Doston, aaj hum is slide ko samjhenge aur yaad rakhenge."'));
  };
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0 });
  assert(r.aiCount === 3 && r.points[3] === null && r.points[4] === null, `partial aiCount=${r.aiCount}`);
  assert(calls === 3, `no retry singles calls=${calls} (1 ok batch + 2 provider tries)`);
  console.log('PASS partial: failed batch null/Smart, no single-slide retry loop');
}

// Credits stripped from input payload
assert(!/Avantiputra|Wikimedia/i.test(stripSlideCredits('Map 2600-1900\nAvantiputra Wikimedia Commons')), 'credits stripped');
assert(stripSlideCredits('Map 2600-1900\nAvantiputra Wikimedia Commons').includes('2600-1900'), 'fact kept');
assert(parsePoints('```json\n{"points":["a"]}\n```', 1, 'x')[0] === 'a', 'fence');
console.log('PASS credits stripped from payload, robust JSON');

// v2.34.1 minimal guard: slide 15 symbols, invented numbers + English
{
  const slide15 = 'Symbols: unicorn, bull, elephant, rhinoceros, tiger, pictographic script undeciphered';
  const bad = 'Teacher says: "The seal thickness was 375-400 and in year 2000 and 2025 scholars studied these symbols."';
  assert(pointGuardReason(bad, slide15, 'hinglish', 15)?.startsWith('invented_number'), 'invented 375/2000/2025 rejected');
  const english = 'Teacher says: "These symbols show animals and the script is still undeciphered today."';
  assert(pointGuardReason(english, slide15, 'hinglish', 15) === 'language_hinglish', 'full English rejected in Hinglish');
  const clean = 'Teacher says: "Doston, aaj hum in symbols ko samjhenge aur yaad rakhenge, script abhi tak padhi nahi gayi hai."';
  assert(pointGuardReason(clean, slide15, 'hinglish', 15) === null, 'clean Hinglish symbols point passes');
  assert(pointGuardReason('Teacher says: "Doston, aaj hum 3300 se 1300 aur 12.5 lakh sq km samjhenge aur yaad rakhenge."',
    'Period 3300-1300 BCE area 12.5 lakh sq km', 'hinglish', 1) === null, 'real numbers+unit pass');
  assert(pointGuardReason('Teacher says: "Doston, aaj hum 1873 samjhenge aur yaad rakhenge."',
    'Cunningham 1853-73 seals', 'hinglish', 2) === null, 'year shorthand expansion passes');
  // Guard drops only the bad point, batch mate lands, no extra call
  clearLectureAiCache();
  let calls = 0;
  const slides = [{ page: 15, text: slide15 }, { page: 16, text: 'Great Bath Mohenjodaro' }];
  const mock = async () => { calls++; return ok([bad, 'Teacher says: "Doston, aaj hum Great Bath ko samjhenge aur yaad rakhenge."']); };
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0 });
  assert(r.aiCount === 1 && r.points[0] === null && r.points[1] && calls === 1 && r.stats.guarded === 1,
    `guard drop one aiCount=${r.aiCount} calls=${calls} guarded=${r.stats.guarded}`);
  console.log('PASS minimal guard: invented/English dropped alone, mate lands, 1 call (no slow retry)');
}

console.log('AI MOCK PASS all (simple single pass + minimal guard)');
