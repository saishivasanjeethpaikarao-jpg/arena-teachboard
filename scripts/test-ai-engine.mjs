// Per-slide background engine: current first, prefetch next, cache
// seed never re-requested, reprioritize on slide jump, failure skips.
import { execSync } from 'node:child_process';
execSync('npx esbuild src/lib/lectureAiEngine.ts --bundle --format=esm --outfile=/tmp/lectureAiEngine.mjs', { stdio: 'ignore' });
const { runLectureAiEngine, slidePriorityOrder } = await import('/tmp/lectureAiEngine.mjs');
function assert(c, m) { if (!c) { console.error('FAIL', m); process.exit(1); } }

assert(JSON.stringify(slidePriorityOrder(10, 4, [0, 2, 4, 5, 9])) === JSON.stringify([4, 5, 9, 2, 0]), 'current,next,forward,back');
console.log('PASS priority: current slide first, next prefetch forward');

{
  const order = [];
  let current = 2;
  const r = await runLectureAiEngine({
    total: 6,
    existingPoints: [null, null, 'cached', null, null, null],
    getCurrentIndex: () => current,
    concurrency: 1,
    fetchSlide: async (i) => { order.push(i); if (i === 3) current = 0; return `AI ${i}`; },
  });
  assert(order[0] === 3, `next slide first (current cached) order=${order}`);
  assert(!order.includes(2), 'cached never re-requested');
  assert(order[1] === 0, `reprioritized to jumped slide order=${order}`);
  assert(r.aiCount === 6, 'all landed incl cache');
  console.log(`PASS engine: order=${order.join(',')} cache kept, jump reprioritizes`);
}

{
  const landed = [];
  const r = await runLectureAiEngine({
    total: 4,
    getCurrentIndex: () => 0,
    concurrency: 2,
    fetchSlide: async (i) => { if (i === 1) throw new Error('provider down'); return `AI ${i}`; },
    onPoint: (i, pt, done) => landed.push([i, done]),
  });
  assert(r.aiCount === 3 && r.failed.includes(1) && r.points[1] === null, 'failed slide Smart kept');
  assert(landed.length === 3 && landed[landed.length - 1][1] === 3, 'progress monotonic to 3');
  console.log('PASS engine: one failure skips, rest land, progress counts landed');
}
console.log('AI ENGINE PASS all');
