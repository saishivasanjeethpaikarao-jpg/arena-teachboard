import assert from 'node:assert/strict';
import {
  DEFAULT_TOOL_SETTINGS,
  sanitizeToolSettings,
  sizeForTool,
  withRecentColor,
} from '../src/lib/toolSettings.ts';

assert.deepEqual(sanitizeToolSettings(null), DEFAULT_TOOL_SETTINGS);
assert.deepEqual(sanitizeToolSettings('junk'), DEFAULT_TOOL_SETTINGS);

const s = sanitizeToolSettings({
  tool: 'laser', // not remembered: falls back to pen
  color: '#00ff88',
  recentColors: ['#00ff88', 'bad', '#00FF88', '#123456'],
  penSize: 99,
  markerSize: 0.001,
  eraserSize: 'big',
  opacity: 4,
});
assert.equal(s.tool, 'pen');
assert.equal(s.color, '#00FF88');
assert.deepEqual(s.recentColors, ['#00FF88', '#123456']);
assert.equal(s.penSize, 0.012);
assert.equal(s.markerSize, 0.012);
assert.equal(s.eraserSize, DEFAULT_TOOL_SETTINGS.eraserSize);
assert.equal(s.opacity, 1);

const r = withRecentColor(s, '#abcdef');
assert.equal(r.color, '#ABCDEF');
assert.deepEqual(r.recentColors, ['#ABCDEF', '#00FF88', '#123456']);
assert.equal(withRecentColor(s, 'red'), s);

assert.equal(sizeForTool(s, 'pen'), s.penSize);
assert.equal(sizeForTool(s, 'highlighter'), s.markerSize);
assert.equal(sizeForTool(s, 'eraser'), s.eraserSize);

console.log('tool settings: all assertions passed');
