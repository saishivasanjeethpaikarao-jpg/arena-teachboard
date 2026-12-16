/**
 * Slide-only capture by compositing the slide canvases directly.
 *
 * RestrictionTarget (Element Capture) proved unreliable on the teacher's
 * PC: the recorded file came out audio-only even though the slide was
 * visible on screen. Compositing the PDF canvas + annotation canvas onto
 * an offscreen canvas and capturing that stream cannot include Teach
 * Board controls, timing, or toasts (they are DOM, not canvas), needs no
 * share picker, and keeps working when Present/fullscreen resizes the
 * slide mid-recording (each frame is letterboxed into a fixed size).
 */
export type RecordingQuality = '720' | '1080' | '1440' | '2160';
export const RECORDING_QUALITY_PRESETS: Record<RecordingQuality,{label:string;width:number;height:number;videoBitsPerSecond:number}> = {
  '720': { label: 'HD 720p', width: 1280, height: 720, videoBitsPerSecond: 5_000_000 },
  '1080': { label: 'Full HD 1080p', width: 1920, height: 1080, videoBitsPerSecond: 8_000_000 },
  '1440': { label: '2K/QHD 1440p', width: 2560, height: 1440, videoBitsPerSecond: 16_000_000 },
  '2160': { label: '4K 2160p', width: 3840, height: 2160, videoBitsPerSecond: 35_000_000 },
};

export function createSlideCaptureStream(container: HTMLElement, quality: RecordingQuality = '1080'): {
  stream: MediaStream;
  stop: () => void;
} | null {
  const rect = container.getBoundingClientRect();
  if (rect.width < 100 || rect.height < 100) return null;
  if (container.querySelectorAll('canvas').length === 0) return null;

  // Fit the slide inside the selected quality box preserving aspect.
  // The PDF/annotation canvases are rendered at matching pixel width
  // (renderMinWidth), so this uses real source pixels, not upscale blur.
  const preset = RECORDING_QUALITY_PRESETS[quality];
  const scale = Math.min(preset.width / rect.width, preset.height / rect.height);
  const width = Math.max(2, Math.round((rect.width * scale) / 2) * 2);
  const height = Math.max(2, Math.round((rect.height * scale) / 2) * 2);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = width > 1920 ? 'medium' : 'high';

  // Cache the layer list: querySelectorAll over a continuous deck (every
  // slide in the DOM) 30x/second was pure overhead. Refresh only when a
  // cached layer leaves the DOM or periodically for newly mounted slides.
  let layers: HTMLCanvasElement[] = Array.from(container.querySelectorAll('canvas'));
  let frameCount = 0;
  const drawFrame = () => {
    frameCount += 1;
    if (
      frameCount % 30 === 0 ||
      layers.some((layer) => !layer.isConnected)
    ) {
      layers = Array.from(container.querySelectorAll('canvas'));
    }
    const box = container.getBoundingClientRect();
    if (box.width < 10 || box.height < 10) return;
    // Letterbox the current slide area into the fixed output size.
    const fit = Math.min(width / box.width, height / box.height);
    const offsetX = (width - box.width * fit) / 2;
    const offsetY = (height - box.height * fit) / 2;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(offsetX, offsetY, box.width * fit, box.height * fit);
    ctx.clip();
    layers.forEach((layer) => {
      if (!layer.width || !layer.height) return;
      const r = layer.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      if (r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom) return;
      try {
        ctx.drawImage(
          layer,
          offsetX + (r.left - box.left) * fit,
          offsetY + (r.top - box.top) * fit,
          r.width * fit,
          r.height * fit
        );
      } catch {
        // A tainted/unreadable layer must not kill the whole recording.
      }
    });
    ctx.restore();
  };

  drawFrame();
  let raf = 0;
  let lastDraw = 0;
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    if (now - lastDraw < 1000 / 30) return;
    lastDraw = now;
    drawFrame();
  };
  raf = requestAnimationFrame(loop);
  const stream = canvas.captureStream(30);
  return {
    stream,
    stop: () => cancelAnimationFrame(raf),
  };
}
