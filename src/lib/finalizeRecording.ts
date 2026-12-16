/**
 * MediaRecorder writes fragmented MP4 / duration-less WebM. Many Windows
 * players cannot seek/forward those files. Remux (stream-copy, no re-encode)
 * into a normal fast-start MP4 with a complete moov index + duration.
 * Falls back to the original blob if remuxing is unavailable.
 */
export async function finalizeRecordingBlob(blob: Blob): Promise<{ blob: Blob; extension: string; remuxed: boolean }> {
  try {
    const {
      ALL_FORMATS,
      BlobSource,
      BufferTarget,
      Conversion,
      Input,
      Mp4OutputFormat,
      Output,
    } = await import('mediabunny');

    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const target = new BufferTarget();
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    });
    const conversion = await Conversion.init({ input, output });
    if (!conversion.isValid) throw new Error('Recording cannot be remuxed');
    await conversion.execute();
    if (!target.buffer || target.buffer.byteLength === 0) throw new Error('Empty remux output');
    return {
      blob: new Blob([target.buffer], { type: 'video/mp4' }),
      extension: 'mp4',
      remuxed: true,
    };
  } catch (err) {
    console.warn('Seekable MP4 remux failed; downloading original recording', err);
    return {
      blob,
      extension: blob.type.includes('mp4') ? 'mp4' : 'webm',
      remuxed: false,
    };
  }
}
