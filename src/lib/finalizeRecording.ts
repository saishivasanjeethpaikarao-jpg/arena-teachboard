/**
 * MediaRecorder writes fragmented MP4 / duration-less WebM, and a bare
 * 'video/mp4' recording in Chrome actually contains VP9 + Opus -- Windows
 * Media Player cannot decode VP9, so the lesson opens as audio-only with
 * a music icon. Always finalize to a fast-start MP4 with H.264 (avc)
 * video: stream-copy when already H.264, transcode otherwise. Audio is
 * AAC when the browser can encode it, otherwise the original Opus/AAC
 * track is copied. The output is re-parsed and verified before download;
 * a conversion that would drop the video track is rejected instead of
 * silently saving audio-only. Falls back to the original blob only if
 * finalizing is impossible.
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
      Quality,
    } = await import('mediabunny');

    const probe = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const videoTracks = await probe.getVideoTracks();
    const audioTracks = await probe.getAudioTracks();
    if (videoTracks.length === 0) throw new Error('Recording has no video track');
    // A track header with no packets is the audio-only bug: reject early
    // instead of converting an empty video track.
    const inputVideoDuration = await videoTracks[0].computeDurationOrNull();
    if (!inputVideoDuration || inputVideoDuration <= 0) {
      throw new Error('Recording video track has no frames');
    }
    const videoCodec = await videoTracks[0].getCodec();
    const audioCodec = audioTracks.length > 0 ? await audioTracks[0].getCodec() : null;

    // Fixed, even output dimensions. Entering/leaving Present/fullscreen
    // mid-recording changes the captured frame size; normalizing to one
    // size (letterboxed) keeps a single valid H.264 stream instead of a
    // dimension-changing file many players reject or show as audio-only.
    const rawWidth = await videoTracks[0].getDisplayWidth();
    const rawHeight = await videoTracks[0].getDisplayHeight();
    const scale = Math.min(1, 3840 / rawWidth, 2160 / rawHeight);
    const width = Math.max(2, Math.round((rawWidth * scale) / 2) * 2);
    const height = Math.max(2, Math.round((rawHeight * scale) / 2) * 2);
    probe.dispose();

    // Audio plans in preference order. AAC encode is unavailable in some
    // Chrome builds; copying the original Opus track still gives a valid
    // H.264 MP4 that Windows 11 Media Player plays with voice.
    const audioPlans: Array<{ codec: 'aac' | 'opus' | 'mp3'; quality?: InstanceType<typeof Quality> }> =
      audioTracks.length === 0
        ? [{ codec: 'aac' }]
        : audioCodec === 'aac'
          ? [{ codec: 'aac' }]
          : [
              { codec: 'aac', quality: new Quality({ bitrate: 128_000 }) },
              // MP3 before Opus copy: Windows Media Player plays MP3
              // voice in MP4, but may stay silent on Opus-in-MP4.
              { codec: 'mp3', quality: new Quality({ bitrate: 128_000 }) },
              ...(audioCodec === 'opus' ? [{ codec: 'opus' as const }] : []),
            ];

    let lastError: unknown = null;
    for (const audioPlan of audioPlans) {
      try {
        const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
        const target = new BufferTarget();
        const output = new Output({
          format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
          target,
        });
        const conversion = await Conversion.init({
          input,
          output,
          tracks: 'primary',
          video: {
            codec: 'avc',
            width,
            height,
            fit: 'contain',
            // Quality forces a transcode; only set it when transcoding is
            // required, so H.264 recordings stay a fast stream-copy remux.
            ...(videoCodec === 'avc' ? {} : { quality: new Quality({ bitrate: width > 2560 ? 35_000_000 : width > 1920 ? 16_000_000 : width > 1280 ? 8_000_000 : 5_000_000 }) }),
          },
          audio: audioPlan,
          showWarnings: false,
        });
        // isValid alone is not enough: Mediabunny considers a conversion
        // valid even when the video track was discarded and only audio
        // remains -- exactly the audio-only bug.
        if (!conversion.isValid || conversion.discardedTracks.length > 0) {
          throw new Error(
            `discarded ${conversion.discardedTracks.map((d) => `${d.track.type}:${d.reason}`).join(', ')}`
          );
        }
        if (!conversion.utilizedTracks.some((t) => t.type === 'video')) {
          throw new Error('no video track utilized');
        }
        await conversion.execute();
        input.dispose();
        if (!target.buffer || target.buffer.byteLength === 0) throw new Error('empty output');

        const outBlob = new Blob([target.buffer], { type: 'video/mp4' });

        // Verify the actual output file before download: H.264 video,
        // the planned audio codec, and a real duration for seeking.
        const check = new Input({ source: new BlobSource(outBlob), formats: ALL_FORMATS });
        const outVideo = await check.getVideoTracks();
        const outAudio = await check.getAudioTracks();
        const outVideoCodec = outVideo.length > 0 ? await outVideo[0].getCodec() : null;
        const outAudioCodec = outAudio.length > 0 ? await outAudio[0].getCodec() : null;
        const duration = await check.getDurationFromMetadata();
        const outVideoDuration = outVideo.length > 0
          ? await outVideo[0].computeDurationOrNull()
          : null;
        check.dispose();
        if (outVideoCodec !== 'avc') throw new Error(`output video codec is ${outVideoCodec}, not avc`);
        if (audioTracks.length > 0 && outAudioCodec !== audioPlan.codec) {
          throw new Error(`output audio codec is ${outAudioCodec}, not ${audioPlan.codec}`);
        }
        if (duration !== null && !(duration > 0)) throw new Error('output has no duration');
        if (!outVideoDuration || outVideoDuration <= 0) {
          throw new Error('output video track has no frames');
        }

        return { blob: outBlob, extension: 'mp4', remuxed: true };
      } catch (err) {
        lastError = err;
        console.warn(`Recording finalize with ${audioPlan.codec} audio failed; trying next plan`, err);
      }
    }
    throw lastError ?? new Error('Recording finalize failed');
  } catch (err) {
    console.warn('Seekable H.264 MP4 finalize failed; downloading original recording', err);
    return {
      blob,
      extension: blob.type.includes('mp4') ? 'mp4' : 'webm',
      remuxed: false,
    };
  }
}
