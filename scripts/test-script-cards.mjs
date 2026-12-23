// Exact regression tests (live v2.26): AI final page collapsed
// sections inline -> no interactive cards / no tap reveal. The
// normalizer must turn ANY AI formatting into canonical section
// lines the panel renders as cards.
import { buildSync } from 'esbuild';
buildSync({
  entryPoints: ['src/lib/lecturePlan.ts'],
  bundle: true, format: 'esm', platform: 'neutral',
  outfile: '/tmp/lecturePlan-test.mjs', logLevel: 'silent',
});
const { normalizeScriptSections, assembleClassroomParts } = await import('/tmp/lecturePlan-test.mjs');
function assert(cond, msg) { if (!cond) { console.error('FAIL', msg); process.exit(1); } }

// Collapsed inline AI page (sections run together, pipe + bold + dash)
const collapsed = 'PART 27 — Revision (Slide 27) **Teacher says:** "Aaj revision karte hain, samay 3300-1300 BCE, kshetrafal 12.5 lakh sq km." Students: "Harappa!" Important facts (Board work): • Samay 3300-1300 BCE • Kshetrafal 12.5 lakh sq km | Teacher asks: "Great Bath kahan mila?" Expected answer: Mohenjodaro Memory trick — Great Bath = Mohenjodaro Exam alert: Lothal se confuse mat hona Final Revision — Rapid Fire: Teacher asks: "Harappa ki khudai kisne ki?" Expected answer: Daya Ram Sahni Teacher asks: "Dockyard kahan tha?" Expected answer: Lothal Closing statement: "Dhanyavaad students."';
const n = normalizeScriptSections(collapsed);
console.log(n);
const lines = n.split('\n');
const starts = (label) => lines.filter((l) => l.toLowerCase().startsWith(label.toLowerCase())).length;
assert(starts('Teacher says:') === 1, 'teacher says card line');
assert(starts('Students response:') === 1, 'students chip line');
assert(starts('Important facts (Board work):') === 1, 'board work card line');
assert(lines.filter((l) => l.startsWith('•')).length === 2, 'board bullets split');
assert(starts('Teacher asks:') === 3, `teacher asks x3 got ${starts('Teacher asks:')}`);
assert(starts('Expected answer:') === 3, `tap-reveal answers x3 got ${starts('Expected answer:')}`);
assert(starts('Memory trick:') === 1, 'memory trick card');
assert(starts('Exam alert:') === 1, 'exam alert card');
assert(starts('Final Revision') === 1, 'rapid fire header');
assert(starts('Closing statement:') === 1, 'closing card');
assert(!lines.some((l) => l.includes('| Teacher')), 'no pipe-collapsed sections');
console.log('PASS collapsed AI page -> canonical card lines, 3 tap-reveal answers');

// Assemble: AI segment inline on last page still gets cards + tail
const slides = [
  { page: 1, lines: ['Indus Valley Civilisation', 'Samay: 3300-1300 BCE', 'Kshetrafal: 12.5 lakh sq km'] },
  { page: 2, lines: ['Great Bath Mohenjodaro'] },
];
const script = assembleClassroomParts(
  ['Teacher says: "Samay 3300-1300 BCE hai, kshetrafal 12.5 lakh sq km hai." Expected answer: 3300-1300 BCE',
   collapsed],
  slides, 'hinglish', '01-indus.pdf');
const last = script.points[1].split('\n');
assert(last.filter((l) => l.startsWith('Expected answer:')).length >= 3, 'assembled last page reveal cards');
assert(!script.points.join('\n').includes('Target audience'), 'no target audience line');
console.log('PASS assembleClassroomParts normalizes AI segments');
console.log('CARDS PASS all');

// Page2/3 exact: topic not NUMBERS, no credits, title not (1980), no greeting repeat
{
  const { buildClassroomScript, readableLines } = await import('/tmp/lecturePlan-test.mjs');
  const slides = [
    { page: 1, lines: ['Indus Valley Civilisation', 'Samay: 3300-1300 BCE', 'Kshetrafal: 12.5 lakh sq km'] },
    { page: 2, lines: ['Numbers: 2600-1900', 'Avantiputra | Wikimedia Commons | Creative Commons CC BY-SA copyright', 'मानचित्र'] },
    { page: 3, lines: ['(1980)', 'Numbers: 2600-1900', 'परिपक्व काल के प्रमुख स्थल'] },
  ];
  assert(!/Avantiputra|Wikimedia|Creative/i.test(readableLines(slides[1].lines).join(' ')), 'payload credits stripped');
  const script = buildClassroomScript(slides, 'hinglish', '01-indus.pdf');
  const all = script.points.join('\n');
  console.log(script.points[1].split('\n').slice(0,3).join('\n'));
  console.log(script.points[2].split('\n').slice(0,3).join('\n'));
  assert(script.points[1].includes('PART 2 — Paripakva Kaal (Mature Period) — 2600–1900 BCE'), 'page2 topic mature period');
  assert(!/PART 2 — NUMBERS/i.test(all) && !/Avantiputra|Wikimedia|Creative Commons|copyright/i.test(all), 'no NUMBERS topic / credits');
  assert(script.points[1].includes('2600–1900 BCE'), 'page2 speaks mature period');
  assert(!script.points[2].includes('(1980)'), 'page3 title garble gone');
  assert(!script.points[2].includes('1980'), 'page3 body/board garble year gone');
  // Richer live-like page 3: stored Numbers line carrying 1980
  const rich = buildClassroomScript([
    { page: 1, lines: ['Indus Valley Civilisation', 'Samay: 3300-1300 BCE'] },
    { page: 3, lines: ['(1980)', 'Numbers: 2600-1900 • 1980', 'परिपक्व काल 2600-1900 BCE', 'हड़प्पा — अन्नागार', 'मोहनजोदड़ो — महान स्नानागार'] },
  ], 'hinglish', '01-indus.pdf');
  assert(!rich.points[1].includes('1980'), `rich page3 1980 gone: ${rich.points[1]}`);
  assert(rich.points[1].includes('2600'), 'rich page3 range kept');
  assert(!/Namaste|Welcome|Good morning/i.test(script.points.slice(1).join('\n')), 'no greeting repeat pages 2-3');
  console.log('PASS page2/3 script: mature-period topic, credits gone, (1980) gone, greeting page1 only');
}
console.log('PAGE23 PASS all');

// Slide 15 number context: symbols count != BCE, seals 2000+, prize 2025
{
  const { buildClassroomScript } = await import('/tmp/lecturePlan-test.mjs');
  const slides = [
    { page: 1, lines: ['Indus Valley Civilisation', 'Samay: 3300-1300 BCE', 'Kshetrafal: 12.5 lakh sq km'] },
    { page: 15, lines: [
      'लिपि और मुहरें',
      'लिपि में लगभग 375-400 चिह्न (symbols) मिले हैं',
      '2000+ मुहरें (seals) मिली हैं',
      'लिपि पढ़ने पर 2025 में पुरस्कार (prize) घोषित हुआ',
    ]},
    { page: 15, lines: ['Numbers: 375-400 • 2000 • 2025', 'चिह्न 375-400 हैं, मुहरें 2000+ मिलीं, 2025 पुरस्कार'] },
  ];
  for (const s of [buildClassroomScript(slides.slice(0,2),'hinglish','01-indus.pdf'),
                   buildClassroomScript([slides[0],slides[2]],'hinglish','01-indus.pdf')]) {
    const p = s.points[1];
    assert(p.includes('Symbols (चिह्न): 375–400'), `symbols count labelled: ${p}`);
    assert(p.includes('Seals (मुहरें): 2000+'), 'seals 2000+ labelled');
    assert(p.includes('Prize year (पुरस्कार): 2025'), 'prize 2025 context');
    assert(!/375[–-]400 BCE|Samay Kaal|samay 375|Ye samay aapas/.test(p), 'no BCE/Samay Kaal for counts');
    assert(!/• 375-400\n|• 2000\n|• 2025\n/.test(p), 'no bare board numbers');
  }
  const en = buildClassroomScript(slides.slice(0,2),'english','01-indus.pdf').points[1];
  assert(en.includes('Remember the count') && en.includes('Prize year'), 'english count/prize connectors');
  assert(buildClassroomScript(slides.slice(0,2),'hinglish','01-indus.pdf').points[0].includes('3300'), 'period range kept');
  console.log('PASS slide15 number context: symbols/seals counts, prize year, no Samay Kaal/BCE');
}

// Slide 15 EXACT live extraction (fragmented Hindi): context nouns
// extract broken, clean-Hindi test above passed but live board was
// bare 2000/2025. Salvage must label from fragmented lines.
{
  const { buildClassroomScript, readableLines } = await import('/tmp/lecturePlan-test.mjs');
  const live15 = [
    'प्रा ची न इ ति हा स • HISTORY',
    'पा, जा 15 / 27',
    '▸ सिची ह्न सW ख् या : ला ग भी ग 375–400 लिचा ह्न पू ह चा न< गए हI ।',
    '▸ पा दो थाF : चा ट ( chert ) न मी कां पू र त्थ < कां घ न कां  र वा ज़ें न।',
    '▸ म हा र7 : अ मिधु कां ता र स् टm ट इट ( मी ला या मी पू त्थ र ) कां  ; अब ता कां 2000 स<',
    '▸ उ पा या= गा : था= लिला याW वा स मी न पू र मी हर — स् वा मिमी त् वा वा स र क्षा  कां ',
    'म हा र पा र सW भ  स्  म का न म पा दो अW तिका हा=  था । र= ची का थ् या : सिं सU धु  लिला विपू पू ढ़ी न< पू र $ 1 मिमी लिला या न इ न मी कां  घ* ष र्णा  ई हु',
    'ह= ( ता मिमी ला न ड सर कां  र , 2025) — आ जो ता कां कां * ई सफ ला न हh !',
  ];
  const readable = readableLines(live15);
  assert(readable.includes('चिह्न: 375–400'), `fragmented symbols salvaged: ${readable}`);
  assert(readable.includes('मुहरें: 2000+'), `fragmented seals salvaged: ${readable}`);
  assert(readable.includes('पुरस्कार: 2025'), `fragmented prize salvaged: ${readable}`);
  const p = buildClassroomScript([
    { page: 1, lines: ['Indus Valley Civilisation', 'Samay: 3300-1300 BCE'] },
    { page: 15, lines: live15 },
  ], 'hinglish', '01-indus.pdf').points[1];
  assert(p.includes('Symbols (चिह्न): 375–400'), 'live symbols labelled');
  assert(p.includes('Seals (मुहरें): 2000+'), 'live seals labelled');
  assert(p.includes('Prize year (पुरस्कार): 2025'), 'live prize labelled');
  assert(!/• 375[–-]400\n|• 2000\n|• 2025\n/.test(p), `no bare board numbers live: ${p}`);
  assert(!/Samay Kaal|375[–-]400 BCE/.test(p), 'no Samay Kaal/BCE live');
  console.log('PASS slide15 EXACT live fragmented extraction labelled');
}
// PLAN bump must not clear aiPoints (cache reset issue)
{
  const fs = await import('fs');
  const panel = fs.readFileSync('src/components/LectureCuePanel.tsx', 'utf8');
  assert(!/aiPoints: staleAuto/.test(panel), 'loadStored preserves aiPoints on stale version');
  assert(!/planVersion === PLAN_VERSION\)\s*\n?\s*\? \(current\.aiPoints/.test(panel), 'seed ignores planVersion');
  assert(/current\.fileKey === fileKey && \(current\.planLanguage/.test(panel), 'seed same deck+language');
  console.log('PASS PLAN bump preserves aiPoints');
}
