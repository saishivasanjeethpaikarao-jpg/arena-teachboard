import type { ViewportState } from '../types';

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 2.5;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

/**
 * Pan is stored as a fraction of the stage size. The useful pan range grows
 * with zoom: anchoring a corner at 250% legitimately needs a larger pan than
 * anchoring the same corner at 100%. A fixed ±0.85 clamp used to cut that pan
 * off mid-gesture, which made the page jump back while pinching.
 */
export function clampViewport(viewport: ViewportState): ViewportState {
  const zoom = clampZoom(Number(viewport.zoom) || 1);
  const maxPan = 0.35 + 0.5 * zoom;
  const clampPan = (value: number) =>
    Math.max(-maxPan, Math.min(maxPan, Number.isFinite(value) ? value : 0));
  return { zoom, panX: clampPan(viewport.panX), panY: clampPan(viewport.panY) };
}

/**
 * Zoom while keeping the content under an anchor point fixed on screen.
 * Anchor offsets are measured from the stage centre, divided by the stage
 * size, so (0, 0) is the centre and (0.5, 0.5) is the bottom-right corner.
 *
 * Screen offset of a content point u is: pan + zoom * (u - 0.5).
 * Solving for the pan that keeps the anchored point at the same screen
 * offset after the zoom gives the formula below.
 */
export function zoomAtAnchor(
  prev: ViewportState,
  nextZoom: number,
  anchorX: number,
  anchorY: number
): ViewportState {
  const zoom = clampZoom(nextZoom);
  const ratio = zoom / clampZoom(prev.zoom);
  return clampViewport({
    zoom,
    panX: anchorX - (anchorX - prev.panX) * ratio,
    panY: anchorY - (anchorY - prev.panY) * ratio,
  });
}

/**
 * Full pinch: the content point that started under the fingers' midpoint
 * stays under the (possibly moved) midpoint, so pinch-zoom and two-finger
 * pan feel like one gesture instead of the page sliding away from the hand.
 */
export function pinchViewport(
  start: ViewportState,
  startMidX: number,
  startMidY: number,
  currentMidX: number,
  currentMidY: number,
  distanceRatio: number
): ViewportState {
  const zoom = clampZoom(start.zoom * distanceRatio);
  const ratio = zoom / clampZoom(start.zoom);
  return clampViewport({
    zoom,
    panX: currentMidX - (startMidX - start.panX) * ratio,
    panY: currentMidY - (startMidY - start.panY) * ratio,
  });
}

/** Smooth ctrl-wheel / trackpad-pinch zoom factor from a wheel delta. */
export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  const pixels =
    deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 800 : deltaY;
  const factor = Math.exp(-pixels * 0.0016);
  return Math.max(0.8, Math.min(1.25, factor));
}

export interface ContinuousScrollInput {
  scrollLeft: number;
  scrollTop: number;
  /** Anchor point inside the scroll container, in px from its top-left. */
  anchorX: number;
  anchorY: number;
  /** Layout position of the (untransformed) slide column in scroll content. */
  columnOffsetLeft: number;
  columnOffsetTop: number;
  columnWidth: number;
  columnHeight: number;
  pageCount: number;
  prev: ViewportState;
  next: ViewportState;
}

/**
 * Continuous (all-pages) mode scales the whole slide column with a CSS
 * transform whose origin is the column's top centre. Without compensation,
 * zooming while scrolled to page 5 moves that page by
 * (zoomChange × its distance from the top of the column) — the visible
 * up/down glitch. This returns the scroll position that keeps the content
 * under the anchor exactly where it was on screen.
 *
 * Pan Y is a fraction of one slide's height (columnHeight / pageCount),
 * matching single-page mode; pan X is a fraction of the column width.
 */
export function continuousPanTranslateY(
  viewport: ViewportState,
  columnHeight: number,
  pageCount: number
): number {
  return (viewport.panY * columnHeight) / Math.max(1, pageCount);
}

export function continuousCompensatedScroll(input: ContinuousScrollInput): {
  scrollLeft: number;
  scrollTop: number;
} {
  const {
    scrollLeft,
    scrollTop,
    anchorX,
    anchorY,
    columnOffsetLeft,
    columnOffsetTop,
    columnWidth,
    columnHeight,
    pageCount,
    prev,
    next,
  } = input;

  // Content point (in untransformed column coordinates) under the anchor.
  const prevTy = continuousPanTranslateY(prev, columnHeight, pageCount);
  const contentY =
    (scrollTop + anchorY - columnOffsetTop - prevTy) / clampZoom(prev.zoom);
  const originX = columnOffsetLeft + columnWidth / 2;
  const contentX =
    columnWidth / 2 +
    (scrollLeft + anchorX - originX - prev.panX * columnWidth) /
      clampZoom(prev.zoom);

  const nextTy = continuousPanTranslateY(next, columnHeight, pageCount);
  return {
    scrollTop:
      columnOffsetTop + nextTy + clampZoom(next.zoom) * contentY - anchorY,
    scrollLeft:
      originX +
      next.panX * columnWidth +
      clampZoom(next.zoom) * (contentX - columnWidth / 2) -
      anchorX,
  };
}
