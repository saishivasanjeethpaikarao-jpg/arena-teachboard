import { generateAiLecturePlan, lectureAiProviders, batchSlides, parsePoints, validatePointLanguage, clearLectureAiCache, LECTURE_AI_CACHE_VERSION } from '../server/lectureAi.js';
const env = { TEACHBOARD_GROQ_API_KEY: 'test-groq', TEACHBOARD_NVIDIA_API_KEY: 'test-nvidia' };
console.log('providers', lectureAiProviders(env).map((p) => p.name + ':' + p.model).join(' -> '), 'cache', LECTURE_AI_CACHE_VERSION);
const quiet = { warn: () => {} };
const ok = (points, raw) => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: raw ?? JSON.stringify({ points }) } }] }) });
const fail = (status) => ({ ok: false, status, headers: { get: () => '1' }, json: async () => ({}) });
function assert(cond, msg) { if (!cond) { console.error('FAIL', msg); process.exit(1); } }
const batchN = (opts) => (JSON.parse(opts.body).messages[1].content.match(/^Slide /gm) || []).length;

// Provider fallback
clearLectureAiCache();
{
  const slides = [{ page: 1, text: 'Harappa 1921' }, { page: 2, text: 'Mohenjodaro 1922' }];
  const mock = async (url) => url.includes('groq.com') ? fail(429) : ok(['AI 1', 'AI 2']);
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.aiCount === 2 && r.points.length === 2, 'fallback');
  console.log('PASS groq 429 -> nvidia');
}
assert(await generateAiLecturePlan({ slides: [{ page: 1, text: 'x' }], env: {}, fetchFn: async () => fail(500), log: quiet }) === null, 'no key');
console.log('PASS no key -> null');

// 27 slides: parallel batches, rotation, timing, progress, per-slide cache
clearLectureAiCache();
{
  const slides = Array.from({ length: 27 }, (_, i) => ({ page: i + 1, text: `Indus fact ${i + 1} ` + 'fact '.repeat(120) }));
  assert(batchSlides(slides).every((b) => b.length <= 3), 'batch size');
  let inFlight = 0, maxInFlight = 0, groqCalls = 0, nvidiaCalls = 0;
  const progress = [];
  const mock = async (url, opts) => {
    inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
    if (url.includes('groq.com')) groqCalls += 1; else nvidiaCalls += 1;
    await new Promise((r) => setTimeout(r, 300));
    inFlight -= 1;
    const n = batchN(opts);
    return ok(Array.from({ length: n }, (_, i) => `AI point ${i}`));
  };
  const t0 = Date.now();
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0, onProgress: (p) => progress.push(p.done) });
  const elapsed = Date.now() - t0;
  assert(r.aiCount === 27, `27 aiCount=${r.aiCount}`);
  assert(maxInFlight === 2, `sequential-per-provider max=${maxInFlight} (1/provider x 2)`);
  assert(groqCalls > 0 && nvidiaCalls > 0, `rotation groq=${groqCalls} nvidia=${nvidiaCalls}`);
  assert(elapsed >= 1400 && elapsed < 2400, `per-provider sequential timing ${elapsed}ms (9 batches, ~5/provider x 300ms)`);
  assert(progress.length >= 3 && progress[progress.length - 1] === 27, `progress ${progress}`);
  console.log(`PASS 27 slides sequential-per-provider: ${elapsed}ms, maxConcurrent=${maxInFlight}, groq=${groqCalls} nvidia=${nvidiaCalls}, progress=${progress.join(',')}`);
  // Second call: per-slide cache, zero provider calls
  let calls2 = 0;
  const r2 = await generateAiLecturePlan({ slides, env, fetchFn: async () => { calls2 += 1; return fail(500); }, log: quiet });
  assert(r2.aiCount === 27 && calls2 === 0, `cache calls=${calls2}`);
  console.log('PASS per-slide cache: second 27-slide call made 0 provider calls');
}

// Partial AI: one slide fails on both providers, rest still AI
clearLectureAiCache();
{
  const slides = Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: i === 4 ? 'POISON slide' : `fact ${i}` }));
  const mock = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.messages[1].content.includes('POISON')) return fail(500);
    return ok(Array.from({ length: batchN(opts) }, () => 'AI ok'));
  };
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.aiCount === 5 && r.points[4] === null && r.points.filter(Boolean).length === 5, `partial aiCount=${r.aiCount}`);
  console.log('PASS partial AI: 5/6 AI, failed slide null (Smart kept), no all-or-nothing');
}

// English strict: Hinglish greeting point rejected, retries other provider
clearLectureAiCache();
assert(!validatePointLanguage('Namaste students, aaj hum padhenge', 'english'), 'hinglish greeting invalid');
assert(!validatePointLanguage('Students, सिन्धु घाटी', 'english'), 'devanagari invalid in english');
assert(validatePointLanguage('Students, today we study the Indus Valley, 3300-1300 BCE.', 'english'), 'clean english valid');
{
  const slides = [{ page: 1, text: 'Indus Valley 3300-1300 BCE' }];
  const mock = async (url) => url.includes('groq.com')
    ? ok(['Namaste students, aaj hum Indus Valley padhenge.'])
    : ok(['Students, today we study the Indus Valley, 3300-1300 BCE.']);
  const r = await generateAiLecturePlan({ slides, language: 'english', title: 'Indus Valley Civilisation', env, fetchFn: mock, log: quiet });
  assert(r.aiCount === 1 && r.points[0].startsWith('Students, today'), 'english retry');
  console.log('PASS english strict: Hinglish greeting rejected, clean English from other provider');
}

// Count mismatch -> single-slide retry
clearLectureAiCache();
{
  const slides = [{ page: 1, text: 'a' }, { page: 2, text: 'b' }, { page: 3, text: 'c' }];
  const mock = async (url, opts) => {
    const n = batchN(opts);
    if (url.includes('groq.com')) return n > 1 ? ok(['only one']) : ok(['single']);
    return fail(500);
  };
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.aiCount === 3, 'singles retry');
  console.log('PASS count mismatch -> single-slide retry');
}
assert(parsePoints('```json\n{"points":["a"]}\n```', 1, 'x')[0] === 'a', 'fence');
assert(parsePoints('Here: {"points":[{"text":"b"}]} done', 1, 'x')[0] === 'b', 'prose');
console.log('PASS robust JSON parsing');
console.log('AI MOCK PASS all');

// Strict facts: invented Class 6 / geography / exam / year rejected, retried
clearLectureAiCache();
{
  const { validatePointFacts } = await import('../server/lectureAi.js');
  assert(!validatePointFacts('Students of Class 6, this geography chapter is for SSC Railway. Harappa 1921.', 'Harappa excavated 1921'), 'invented class/exam');
  assert(!validatePointFacts('Harappa was excavated in 1980.', 'Harappa excavated 1921'), 'invented year');
  assert(validatePointFacts('Teacher says: Harappa 1921, Mohenjodaro 1922, period 3300-1300 BCE.', 'Harappa 1921 Mohenjodaro 1922 3300-1300 BCE'), 'real facts pass');
  const slides = [{ page: 1, text: 'Harappa excavated 1921' }];
  const mock = async (url) => url.includes('groq.com')
    ? ok(['Class 6 geography: Harappa 1921 for SSC exam.'])
    : ok(['Teacher says: "Harappa was excavated in 1921."']);
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.aiCount === 1 && r.points[0].includes('1921') && !r.points[0].includes('Class 6'), 'strict facts retry');
  console.log('PASS strict facts: invented Class 6/geography/exam rejected, clean point from other provider');
}

// Retry pass: pages failing first pass (429 exhausted) succeed on retry
clearLectureAiCache();
{
  let groqCalls = 0;
  const slides = Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: `fact ${i} year 1921` }));
  const mock = async (url, opts) => {
    if (url.includes('groq.com')) { groqCalls += 1; return groqCalls <= 1 ? fail(429) : ok(Array.from({ length: batchN(opts) }, () => 'AI retry ok 1921')); }
    return fail(500);
  };
  const progress = [];
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0, onProgress: (p) => progress.push(p.done) });
  assert(r.aiCount === 6, `retry pass aiCount=${r.aiCount}`);
  assert(progress[progress.length - 1] === 6, `retry progress ${progress}`);
  console.log('PASS retry pass: failed pages retried after backoff, 6/6 AI, progress ends at total');
}
console.log('QUALITY PASS all');

// Per-point validation: one invented point in a batch does not discard valid pages
clearLectureAiCache();
{
  const slides = [1,2,3].map(i=>({page:i,text:`Harappa fact year 1921 page ${i}`}));
  let nvidia=0;
  const mock = async (url, opts) => {
    if (url.includes('groq.com')) return ok([
      'Teacher says: "Slide 14 par Harappa 1921, period 3300-1300, area 12.5 lakh."',
      'Class 6 geography SSC invented 1980',
      'Teacher says: "Harappa 1921."']);
    nvidia++; return ok(['Teacher says: "Harappa 1921 retry."']);
  };
  // slide text must contain 3300/1300/12.5 for first point
  slides[0].text += ' 3300-1300 12.5';
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.aiCount === 3, `per-point aiCount=${r.aiCount} ${JSON.stringify(r.points)}`);
  console.log('PASS per-point validation: valid Hinglish pages kept, only invalid page retried');
}
console.log('PARTIAL-KEEP PASS all');

// Unit-aware validation (live v2.26): 12.5 lakh sq km AREA must not
// become 12.5 thousand years DURATION; extent must not vanish.
clearLectureAiCache();
{
  const { validatePointUnits } = await import('../server/lectureAi.js');
  const slide = 'Indus Valley Civilisation Samay: 3300-1300 BCE Kshetrafal: lagbhag 12.5 lakh sq km';
  assert(!validatePointUnits('Teacher says: "Ye sabhyata 12.5 thousand years tak chali."', slide), 'area->duration misuse rejected');
  assert(!validatePointUnits('Teacher says: "Samay 3300-1300 BCE hai."', slide), 'extent missing rejected');
  assert(!validatePointUnits('Teacher says: "Kshetrafal 12.5 thousand sq km hai."', slide), 'lakh->thousand scale rejected');
  assert(validatePointUnits('Teacher says: "Samay 3300-1300 BCE, kshetrafal 12.5 lakh sq km." Board work: • Area 12.5 lakh square kilometres', slide), 'correct area passes');
  const slides = [{ page: 1, text: slide }];
  const mock = async (url) => url.includes('groq.com')
    ? ok(['Teacher says: "Ye sabhyata 12.5 thousand years tak chali, samay 3300-1300 BCE."'])
    : ok(['Teacher says: "Samay 3300-1300 BCE hai aur kshetrafal 12.5 lakh sq km hai."']);
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.aiCount === 1 && r.points[0].includes('12.5 lakh sq km') && !r.points[0].includes('thousand years'), 'unit misuse retried on other provider');
  console.log('PASS unit-aware: 12.5 lakh sq km area only, misuse/extent-missing rejected and retried');
}
console.log('UNIT PASS all');

// Page2/3 live regressions: credits, personality, Hinglish-English, greeting repeat
clearLectureAiCache();
{
  const { validatePointFacts, stripSlideCredits } = await import('../server/lectureAi.js');
  const slide2 = 'Map 2600-1900 BCE | Avantiputra, Wikimedia Commons, Creative Commons CC BY-SA copyright';
  assert(!/Avantiputra|Wikimedia|Creative/i.test(stripSlideCredits(slide2)), 'credits stripped from payload');
  assert(stripSlideCredits(slide2).includes('2600-1900'), 'map fact kept');
  assert(!validatePointFacts('Teacher says: "Avantiputra ek important personality thi, Wikimedia Commons copyright hai."', slide2, '', 2), 'credit/personality rejected');
  assert(!validatePointFacts('Teacher says: "Namaste doston, aaj hum aage badhte hain."', 'Harappa 1921', '', 3), 'greeting page>1 rejected');
  assert(validatePointFacts('Teacher says: "Namaste doston, aaj hum shuru karte hain."', 'Harappa 1921', '', 1), 'greeting page1 allowed');
  const english = 'Teacher says: "Today we will study the mature period of this civilisation and understand how the cities were planned with wide roads, covered drains and standard bricks in every house of the settlement during this long phase of urban life." Students response: "Yes"';
  assert(!validatePointLanguage(english, 'hinglish'), 'full English rejected in Hinglish');
  const hinglish = 'Teacher says: "Aaj hum is sabhyata ke paripakva kaal ko samjhenge, ye samay 2600 se 1900 BCE tak ka hai aur map mein ye kshetra saaf dikhai deta hai, isliye dhyaan se dekhiye aur yaad rakhiye." Students response: "Ji"';
  assert(validatePointLanguage(hinglish, 'hinglish'), 'real Hinglish passes');
  console.log('PASS page2/3: credits stripped, personality/greeting/full-English rejected, Hinglish passes');
}
console.log('CREDITS-HINGLISH PASS all');

// v2.29 regression: v2.28 validation rejected most valid Hinglish
// (aiCount 3/27). Loosened Hinglish/personality/greeting, reasons logged.
clearLectureAiCache();
{
  const { validatePointFacts, pointRejectionReason } = await import('../server/lectureAi.js');
  // English-heavy but real Hinglish dialogue (fact-dense slide) passes
  const mixed = 'Teacher says: "Is slide mein Great Bath, Mohenjodaro, dockyard Lothal, granary Harappa aur standard bricks 4:2:1 ratio ke saath diye gaye hain, ye sab town planning ke important points hain aur exam mein baar baar poochhe jaate hain isliye inhe jagah ke saath jod kar yaad rakhiye." Students response: "Ji"';
  assert(validatePointLanguage(mixed, 'hinglish'), 'english-heavy hinglish passes');
  const bold = '**Teacher says:** "Today we will study the mature period of this civilisation and understand how the cities were planned with wide roads and covered drains in every house of the settlement during this long phase." Students response: "Yes"';
  assert(!validatePointLanguage(bold, 'hinglish'), 'bold-label full English still rejected');
  // Legit personality (discovery slide) passes; credit personality rejected
  assert(validatePointFacts('Teacher says: "Daya Ram Sahni ek important personality the, unhone 1921 mein Harappa ki khudai ki."', 'Daya Ram Sahni 1921 Harappa', '', 5), 'legit personality passes');
  assert(!validatePointFacts('Teacher says: "Avantiputra ek important personality thi."', 'Map 2600-1900', '', 2), 'credit-name personality rejected');
  // Greeting later in point is not a re-greeting; at start still rejected
  assert(validatePointFacts('Teacher says: "Ab hum Great Bath dekhenge, welcome wala point nahi hai ye, 1922 yaad rakhiye."', 'Great Bath 1922', '', 4), 'welcome mid-point passes');
  assert(!validatePointFacts('Teacher says: "Welcome doston, ab Great Bath 1922 dekhenge."', 'Great Bath 1922', '', 4), 'welcome at start page>1 rejected');
  // Rejection reasons are categories
  assert(pointRejectionReason(bold, 'x', 'hinglish', '', 3) === 'language_hinglish', 'reason hinglish');
  assert(pointRejectionReason('Teacher says: "Wikimedia Commons copyright hai."', 'x', 'hinglish', '', 2) === 'credit', 'reason credit');
  assert(pointRejectionReason(mixed, 'Great Bath Mohenjodaro Lothal Harappa', 'hinglish', '', 3) === null, 'reason null valid');
  console.log('PASS v2.29 loosened: mixed Hinglish + legit personality + mid welcome pass, full-English/credit/start-greeting rejected, reasons categorized');
}
console.log('LOOSE-HINGLISH PASS all');

// v2.32 sequential pacing + 429 cooldown + cache reuse + budget
clearLectureAiCache();
{
  // Pacing: same-provider starts spaced by paceMs; max 1 in flight/provider
  const starts = { groq: [], nvidia: [] }; let inFlight = 0, maxInFlight = 0;
  const slides = Array.from({ length: 12 }, (_, i) => ({ page: i + 1, text: `paced fact ${i} 1921` }));
  const mock = async (url, opts) => {
    const name = url.includes('groq.com') ? 'groq' : 'nvidia';
    starts[name].push(Date.now()); inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 60)); inFlight -= 1;
    return ok(Array.from({ length: batchN(opts) }, () => 'Teacher says: "paced 1921 hai."'));
  };
  const t0 = Date.now();
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 250 });
  const elapsed = Date.now() - t0;
  assert(r.aiCount === 12, `paced aiCount=${r.aiCount}`);
  assert(maxInFlight <= 2, `paced maxInFlight=${maxInFlight}`);
  for (const name of ['groq', 'nvidia']) {
    const gaps = starts[name].slice(1).map((t, i) => t - starts[name][i]);
    assert(gaps.every((g) => g >= 230), `${name} pacing gaps=${gaps}`);
  }
  assert(r.stats && r.stats.providerCalls === 4 && r.stats.cacheHits === 0, `stats=${JSON.stringify(r.stats)}`);
  console.log(`PASS v2.32 pacing: 12 slides ${elapsed}ms maxInFlight=${maxInFlight} groqStarts=${starts.groq.length} nvidiaStarts=${starts.nvidia.length} calls=${r.stats.providerCalls}`);
  // Cache reuse: same slide text, different title/order context -> 0 calls
  let calls = 0;
  const r2 = await generateAiLecturePlan({ slides, title: 'Different Title', env, fetchFn: async () => { calls += 1; return fail(500); }, log: quiet, paceMs: 0 });
  assert(r2.aiCount === 12 && calls === 0, `cache reuse calls=${calls}`);
  console.log('PASS v2.32 cache reuse: same text+language, new title, 0 provider calls');
}
// 429 cooldown: groq 429 (Retry-After 1s) first, nvidia down, retry pass fills
clearLectureAiCache();
{
  let groq = 0;
  const slides = [1, 2, 3].map((i) => ({ page: i, text: `cooldown fact ${i} 1921` }));
  const mock = async (url, opts) => {
    if (url.includes('groq.com')) { groq += 1; return groq === 1 ? fail(429) : ok(Array.from({ length: batchN(opts) }, () => 'Teacher says: "cooldown 1921 hai."')); }
    return fail(500);
  };
  const t0 = Date.now();
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0 });
  assert(r.aiCount === 3, `cooldown aiCount=${r.aiCount}`);
  assert(r.stats.rateLimited === 1, `rateLimited=${r.stats.rateLimited}`);
  console.log(`PASS v2.32 429 cooldown: filled 3/3 in ${Date.now() - t0}ms rateLimited=${r.stats.rateLimited} calls=${r.stats.providerCalls}`);
}
// Budget: slow providers, tiny budget -> partial returns promptly, no 4min hang
clearLectureAiCache();
{
  const slides = Array.from({ length: 9 }, (_, i) => ({ page: i + 1, text: `slow fact ${i} 1921` }));
  const mock = async (url, opts) => { await new Promise((r) => setTimeout(r, 400)); return ok(Array.from({ length: batchN(opts) }, () => 'Teacher says: "slow 1921 hai."')); };
  const t0 = Date.now();
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0, budgetMs: 500 });
  const elapsed = Date.now() - t0;
  assert(elapsed < 2500, `budget elapsed=${elapsed}ms`);
  assert(r.aiCount >= 3, `budget partial aiCount=${r.aiCount}`);
  console.log(`PASS v2.32 budget: partial ${r.aiCount}/9 returned in ${elapsed}ms (no retry-pass hang)`);
}
console.log('SEQUENTIAL-PACING PASS all');
// v2.33 accumulation: normalized cache key, monotonic progress, actual provider log
clearLectureAiCache();
{
  const slides = [{ page: 1, text: 'Harappa   1921\n\n  Daya Ram Sahni' }, { page: 2, text: 'Mohenjodaro 1922' }];
  const mock = async (url, opts) => ok(Array.from({ length: batchN(opts) }, () => 'Teacher says: "yeh hai us samay ki baat, hum aaj isko samjhenge."'));
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet, paceMs: 0 });
  assert(r.aiCount === 2, 'v233 first');
  let calls = 0;
  const variant = [{ page: 1, text: 'Harappa 1921\nDaya Ram Sahni' }, { page: 2, text: '  Mohenjodaro   1922 ' }];
  const r2 = await generateAiLecturePlan({ slides: variant, env, fetchFn: async () => { calls += 1; return fail(500); }, log: quiet, paceMs: 0 });
  assert(r2.aiCount === 2 && calls === 0, `normalized cache key calls=${calls}`);
  console.log('PASS v2.33 normalized cache key: whitespace variant = 0 provider calls');
}
clearLectureAiCache();
{
  const logs = [];
  const slides = Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: `mono fact ${i} 1921` }));
  let n = 0;
  const mock = async (url, opts) => {
    n += 1;
    if (n <= 2) return { ok: false, status: 429, headers: { get: () => '1' }, text: async () => JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'TPM limit' } }) };
    return ok(Array.from({ length: batchN(opts) }, () => 'Teacher says: "mono 1921 hai."'));
  };
  const progress = [];
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: { warn: (m) => logs.push(String(m)) }, paceMs: 0, onProgress: (p) => progress.push(p.done) });
  assert(progress.every((d, i) => i === 0 || d >= progress[i - 1]), `progress monotonic ${progress}`);
  assert(progress[progress.length - 1] === r.aiCount, `progress ends aiCount ${progress} vs ${r.aiCount}`);
  assert(logs.some((l) => l.includes('rate_limit_exceeded') && l.includes('model=')), `actual provider log: ${logs.join(' | ')}`);
  assert(logs.some((l) => l.includes('cacheHits=')), 'cache start log');
  console.log(`PASS v2.33 progress monotonic ${progress.join(',')} aiCount=${r.aiCount}, actual provider error logged`);
}
