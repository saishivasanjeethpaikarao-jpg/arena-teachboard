import assert from 'node:assert/strict';
import {
  clampViewport,
  continuousCompensatedScroll,
  continuousPanTranslateY,
  pinchViewport,
  wheelZoomFactor,
  zoomAtAnchor,
} from '../src/lib/viewport.ts';

const close = (a, b, label) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${label}: ${a} !== ${b}`);

// --- Single-page anchored zoom: content under the anchor must not move ---
for (const prev of [
  { zoom: 1, panX: 0, panY: 0 },
  { zoom: 1.4, panX: 0.3, panY: -0.2 },
  { zoom: 2.2, panX: -0.6, panY: 0.5 },
  { zoom: 0.7, panX: 0.1, panY: 0.1 },
]) {
  for (const [ax, ay] of [[0, 0], [0.5, 0.5], [-0.45, 0.3], [0.2, -0.5]]) {
    for (const nextZoom of [0.5, 0.9, 1.25, 1.8, 2.5]) {
      const next = zoomAtAnchor(prev, nextZoom, ax, ay);
      // Content point under the anchor before the zoom.
      const u = 0.5 + (ax - prev.panX) / prev.zoom;
      const v = 0.5 + (ay - prev.panY) / prev.zoom;
      // Its screen offset after the zoom must equal the anchor again,
      // unless pan clamping legitimately engaged.
      const maxPan = 0.35 + 0.5 * next.zoom;
      if (Math.abs(next.panX) < maxPan) {
        close(next.panX + next.zoom * (u - 0.5), ax, 'anchor X drift');
      }
      if (Math.abs(next.panY) < maxPan) {
        close(next.panY + next.zoom * (v - 0.5), ay, 'anchor Y drift');
      }
    }
  }
}

// Centre zoom with existing pan: pan scales with zoom (no sideways jump).
{
  const next = zoomAtAnchor({ zoom: 1, panX: 0.4, panY: -0.2 }, 2, 0, 0);
  close(next.panX, 0.8, 'centre zoom panX');
  close(next.panY, -0.4, 'centre zoom panY');
}

// --- Pinch: start midpoint content follows the moving midpoint ---
{
  const start = { zoom: 1.2, panX: 0.1, panY: 0.05 };
  const next = pinchViewport(start, 0.2, -0.1, 0.32, 0.04, 1.6);
  const u = 0.5 + (0.2 - start.panX) / start.zoom;
  const v = 0.5 + (-0.1 - start.panY) / start.zoom;
  close(next.zoom, 1.92, 'pinch zoom');
  close(next.panX + next.zoom * (u - 0.5), 0.32, 'pinch follows midpoint X');
  close(next.panY + next.zoom * (v - 0.5), 0.04, 'pinch follows midpoint Y');
}

// --- Wheel: smooth, direction-correct, deltaMode aware ---
assert.ok(wheelZoomFactor(-100, 0) > 1, 'wheel up zooms in');
assert.ok(wheelZoomFactor(100, 0) < 1, 'wheel down zooms out');
close(wheelZoomFactor(-3, 1), wheelZoomFactor(-48, 0), 'line delta mode');
assert.ok(wheelZoomFactor(-10000, 0) <= 1.25, 'wheel factor capped');

// --- Pan clamp grows with zoom instead of cutting anchored pans off ---
{
  const corner = zoomAtAnchor({ zoom: 1, panX: 0.85, panY: 0 }, 2.5, 0.5, 0);
  assert.ok(corner.panX > 0.85, 'anchored corner pan survives at 250%');
  assert.deepEqual(clampViewport({ zoom: 9, panX: 99, panY: -99 }), {
    zoom: 2.5,
    panX: 1.6,
    panY: -1.6,
  });
}

// --- Continuous mode: scroll compensation keeps anchored content fixed ---
function screenPos(input, viewport, scroll, contentX, contentY) {
  const originX = input.columnOffsetLeft + input.columnWidth / 2;
  const ty = continuousPanTranslateY(
    viewport,
    input.columnHeight,
    input.pageCount
  );
  return {
    x:
      originX +
      viewport.panX * input.columnWidth +
      viewport.zoom * (contentX - input.columnWidth / 2) -
      scroll.scrollLeft,
    y: input.columnOffsetTop + ty + viewport.zoom * contentY - scroll.scrollTop,
  };
}

for (const pageCount of [1, 5, 26]) {
  for (const prev of [
    { zoom: 1, panX: 0, panY: 0 },
    { zoom: 1.6, panX: 0.2, panY: -0.15 },
    { zoom: 2.4, panX: -0.4, panY: 0.3 },
  ]) {
    for (const nextZoom of [0.6, 1, 1.3, 2.5]) {
      const input = {
        scrollLeft: 40,
        // Scrolled deep into the deck: the old top-origin transform moved
        // this page by zoomChange * ~4000px.
        scrollTop: 3900,
        anchorX: 210,
        anchorY: 330,
        columnOffsetLeft: 24,
        columnOffsetTop: 24,
        columnWidth: 760,
        columnHeight: 720 * pageCount,
        pageCount,
        prev,
        next: { ...prev, zoom: nextZoom },
      };
      const ty = continuousPanTranslateY(prev, input.columnHeight, pageCount);
      const contentY =
        (input.scrollTop + input.anchorY - input.columnOffsetTop - ty) /
        prev.zoom;
      const originX = input.columnOffsetLeft + input.columnWidth / 2;
      const contentX =
        input.columnWidth / 2 +
        (input.scrollLeft + input.anchorX - originX - prev.panX * input.columnWidth) /
          prev.zoom;
      const before = screenPos(input, prev, input, contentX, contentY);
      const compensated = continuousCompensatedScroll(input);
      const after = screenPos(input, input.next, compensated, contentX, contentY);
      close(after.x, before.x, `continuous anchor X (pages=${pageCount})`);
      close(after.y, before.y, `continuous anchor Y (pages=${pageCount})`);
      close(before.x, input.anchorX, 'anchor sanity X');
      close(before.y, input.anchorY, 'anchor sanity Y');
    }
  }
}

console.log('viewport math: all assertions passed');
