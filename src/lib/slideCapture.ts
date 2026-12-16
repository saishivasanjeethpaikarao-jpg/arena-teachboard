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
export function createSlideCaptureStream(container: HTMLElement): {
  stream: MediaStream;
  stop: () => void;
} | null {
  const rect = container.getBoundingClientRect();
  if (rect.width < 100 || rect.height < 100) return null;
  if (container.querySelectorAll('canvas').length === 0) return null;

  const scale = Math.min(1, 1920 / rect.width, 1080 / rect.height);
  const width = Math.max(2, Math.round((rect.width * scale) / 2) * 2);
  const height = Math.max(2, Math.round((rect.height * scale) / 2) * 2);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const drawFrame = () => {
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
    container.querySelectorAll('canvas').forEach((layer) => {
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
  const timer = window.setInterval(drawFrame, 1000 / 30);
  const stream = canvas.captureStream(30);
  return {
    stream,
    stop: () => window.clearInterval(timer),
  };
}
