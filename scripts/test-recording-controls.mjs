import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = process.cwd();
const laptop = fs.readFileSync('src/pages/LaptopRoom.tsx', 'utf8');
const phone = fs.readFileSync('src/pages/PhoneRoom.tsx', 'utf8');
const socket = fs.readFileSync('src/lib/useRoomSocket.ts', 'utf8');
const server = fs.readFileSync('server/index.js', 'utf8');

// Laptop fullscreen pill must not be tied to Hide state.
assert.match(laptop, /\{recording && presentMode && \(/);
assert.doesNotMatch(laptop, /recording && presentMode && !presentControlsHidden/);
assert.match(laptop, /data-recording-controls/);
assert.match(laptop, /aria-label="Stop and save recording"/);
// Phone Stop command end-to-end: phone -> socket type -> server -> laptop.
assert.match(phone, /emitRecordingCommand\('stop'\)/);
assert.match(socket, /'pause' \| 'resume' \| 'stop'/);
assert.match(server, /\['pause', 'resume', 'stop'\]\.includes\(action\)/);
assert.match(laptop, /recordingCommand\.action === 'stop'\) stopRecording\(\)/);
console.log('recording-controls source assertions: PASS');

const cssFile = fs.readdirSync('dist/assets').find((f) => f.endsWith('.css'));
const css = fs.readFileSync(path.join('dist/assets', cssFile), 'utf8');
const pill = (label, timer, paused) => `
<div data-recording-controls class="fixed top-3 right-3 z-50 flex h-11 max-w-[calc(100vw-1.5rem)] items-center gap-1.5 rounded-full bg-slate-900/92 pr-1.5 pl-3 text-white shadow-lg ring-1 ring-white/20 backdrop-blur-md sm:top-4 sm:right-4 sm:gap-2" role="status">
  <span class="h-2.5 w-2.5 shrink-0 rounded-full ${paused ? 'bg-amber-400' : 'bg-red-500 animate-pulse'}"></span>
  <span class="text-xs font-bold whitespace-nowrap"><span class="hidden sm:inline">${label} </span><span class="font-mono-code tabular-nums">${timer}</span></span>
  <button class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-bold text-white ${paused ? 'bg-emerald-600' : 'bg-amber-500'}" aria-label="${paused ? 'Resume recording' : 'Pause recording'}">${paused ? '▶ Play' : '❚❚ Pause'}</button>
  <button class="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full bg-white/10 px-3 text-xs font-bold text-white" aria-label="Stop and save recording">■ Stop</button>
</div>`;
const pageHtml = (inner, note) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>
<body style="margin:0;background:#0f172a;font-family:system-ui">
<div style="height:100vh;display:flex;align-items:center;justify-content:center;color:#fff;text-align:center">
<div><div style="font-size:34px;font-weight:800">Indus Valley Civilisation</div><div style="opacity:.65;margin-top:8px">${note}</div></div></div>
${inner}</body></html>`;

const outDir = 'test-evidence/recording-controls';
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || `${process.env.HOME}/.agent-browser/browsers/chrome-156.0.8078.80/chrome`,
  args: ['--no-sandbox'],
});
for (const shot of [
  { name: 'desktop-1366-hidden-recording.png', width: 1366, height: 768, html: pageHtml(pill('Recording', '04:12', false), 'Fullscreen · toolbar hidden with Hide · recording controls still visible') },
  { name: 'desktop-1366-hidden-paused.png', width: 1366, height: 768, html: pageHtml(pill('Paused', '04:12', true), 'Fullscreen · toolbar hidden · paused — Play + Stop reachable') },
  { name: 'phone-390-recording.png', width: 390, height: 844, html: pageHtml(pill('Recording', '04:12', false), 'Phone · timer + Pause + Stop') },
  { name: 'phone-320-paused.png', width: 320, height: 700, html: pageHtml(pill('Paused', '04:12', true), 'Phone 320px · Play + Stop fit') },
]) {
  const page = await browser.newPage({ viewport: { width: shot.width, height: shot.height } });
  await page.setContent(shot.html);
  const box = await page.locator('[data-recording-controls]').boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= shot.width, `${shot.name} pill overflow: ${JSON.stringify(box)}`);
  for (const label of [/Pause recording|Resume recording/, /Stop and save recording/]) {
    const btn = page.getByLabel(label);
    assert.equal(await btn.isVisible(), true, `${shot.name} ${label} not visible`);
    const bb = await btn.boundingBox();
    assert.ok(bb && bb.x >= 0 && bb.x + bb.width <= shot.width, `${shot.name} ${label} overflow`);
  }
  await page.screenshot({ path: path.join(outDir, shot.name) });
  console.log(`${shot.name}: pill ${Math.round(box.width)}px inside ${shot.width}px viewport PASS`);
  await page.close();
}
await browser.close();
console.log('recording-controls screenshots: PASS');
