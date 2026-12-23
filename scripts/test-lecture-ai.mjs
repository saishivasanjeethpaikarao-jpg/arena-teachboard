import { generateAiLecturePlan, lectureAiProviders, batchSlides, parsePoints } from '../server/lectureAi.js';
const env = { TEACHBOARD_GROQ_API_KEY: 'x', TEACHBOARD_NVIDIA_API_KEY: 'y' };
console.log('providers', lectureAiProviders(env).map((p) => p.name + ':' + p.model).join(' -> '));
const quiet = { warn: () => {} };
const ok = (points, raw) => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: raw ?? JSON.stringify({ points }) } }] }) });
const fail = (status) => ({ ok: false, status, json: async () => ({}) });
function assert(cond, msg) { if (!cond) { console.error('FAIL', msg); process.exit(1); } }
{
  const slides = [{ page: 1, text: 'Harappa 1921' }, { page: 2, text: 'Mohenjodaro 1922' }];
  const mock = async (url) => url.includes('groq.com') ? fail(429) : ok(['AI 1', 'AI 2']);
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.provider === 'nvidia' && r.points.length === 2, 'fallback');
  console.log('PASS groq 429 -> nvidia');
}
assert(await generateAiLecturePlan({ slides: [{ page: 1, text: 'x' }], env: {}, fetchFn: async () => fail(500), log: quiet }) === null, 'no key');
console.log('PASS no key -> null');
{
  const slides = Array.from({ length: 27 }, (_, i) => ({ page: i + 1, text: 'fact '.repeat(180) }));
  assert(batchSlides(slides).every((b) => b.length <= 3), 'batch size');
  let groqCalls = 0;
  const mock = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const n = (body.messages[1].content.match(/^Slide /gm) || []).length;
    if (url.includes('groq.com')) { groqCalls += 1; return fail(413); }
    assert(body.chat_template_kwargs?.enable_thinking === false, 'nvidia thinking off');
    return ok(Array.from({ length: n }, (_, i) => `point ${i}`));
  };
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.points.length === 27 && groqCalls === 1, `27 chunked groqCalls=${groqCalls}`);
  console.log(`PASS 27 slides chunked, groq 413 skipped after 1 call, provider=${r.provider}`);
}
{
  const slides = [{ page: 1, text: 'a' }, { page: 2, text: 'b' }, { page: 3, text: 'c' }];
  const mock = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const n = (body.messages[1].content.match(/^Slide /gm) || []).length;
    if (url.includes('groq.com')) {
      assert(body.reasoning_effort === 'low' && body.include_reasoning === false, 'groq low reasoning');
      return n > 1 ? ok(['only one']) : ok(['single']);
    }
    return fail(500);
  };
  const r = await generateAiLecturePlan({ slides, env, fetchFn: mock, log: quiet });
  assert(r.points.length === 3, 'singles retry');
  console.log('PASS count mismatch -> single-slide retry');
}
assert(parsePoints('```json\n{"points":["a"]}\n```', 1, 'x')[0] === 'a', 'fence');
assert(parsePoints('Here: {"points":[{"text":"b"}]} done', 1, 'x')[0] === 'b', 'prose');
try { parsePoints('', 1, 'x'); assert(false, 'empty'); } catch (e) { assert(e.category === 'empty_content', 'empty category'); }
console.log('PASS robust JSON parsing');
console.log('AI MOCK PASS all');
