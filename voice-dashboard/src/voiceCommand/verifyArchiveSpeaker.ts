type ArchiveRecording = { finish: () => Promise<Blob>; cancel: () => void };

// Wait for a quiet gap after the wake phrase so its tail is not used as the
// command speaker sample. This is not speaker diarization or liveness detection.
async function waitForQuietGap(stream: MediaStream, signal: AbortSignal): Promise<void> {
  const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) throw new Error('AUDIO_ANALYSIS_UNAVAILABLE');
  const context = new AudioContextClass();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const buffer = new Float32Array(analyser.fftSize);
  try {
    await context.resume();
    if (signal.aborted || context.state !== 'running') throw new Error('AUDIO_ANALYSIS_UNAVAILABLE');
    await new Promise<void>((resolve, reject) => {
      let quietSince = 0;
      const started = performance.now();
      const cleanup = () => { window.clearInterval(interval); signal.removeEventListener('abort', abort); };
      const abort = () => { cleanup(); reject(new Error('CANCELLED')); };
      const interval = window.setInterval(() => {
        const now = performance.now();
        if (now - started > 6000) { cleanup(); reject(new Error('QUIET_GAP_NOT_FOUND')); return; }
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        for (const sample of buffer) sum += sample * sample;
        if (Math.sqrt(sum / buffer.length) < 0.015) {
          if (!quietSince) quietSince = now;
          if (now - quietSince >= 450) { cleanup(); resolve(); }
        } else quietSince = 0;
      }, 50);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  } finally {
    source.disconnect();
    await context.close().catch(() => {});
  }
}

// Starts only after CORA is called. Audio stays in memory and is discarded on cancellation.
export async function startArchiveRecording(signal: AbortSignal): Promise<ArchiveRecording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('MICROPHONE_UNAVAILABLE');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); throw new Error('CANCELLED'); }
  try { await waitForQuietGap(stream, signal); }
  catch (error) { stream.getTracks().forEach(track => track.stop()); throw error; }
  if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); throw new Error('CANCELLED'); }
  let recorder: MediaRecorder;
  try {
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(value => MediaRecorder.isTypeSupported(value));
    recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
  } catch (error) { stream.getTracks().forEach(track => track.stop()); throw error; }
  const chunks: BlobPart[] = [];
  let cancelled = false;
  let settled = false;
  let resolveAudio!: (audio: Blob) => void;
  let rejectAudio!: (error: Error) => void;
  const audio = new Promise<Blob>((resolve, reject) => { resolveAudio = resolve; rejectAudio = reject; });
  // A timeout/error may happen before finish() awaits the recording.
  void audio.catch(() => {});
  const cleanup = () => { window.clearTimeout(timer); signal.removeEventListener('abort', cancel); stream.getTracks().forEach(track => track.stop()); };
  const fail = (reason: string) => { if (settled) return; settled = true; cleanup(); rejectAudio(new Error(reason)); };
  const cancel = () => { cancelled = true; if (recorder.state !== 'inactive') { try { recorder.stop(); } catch {} } fail('CANCELLED'); };
  const timer = window.setTimeout(() => { if (recorder.state !== 'inactive') recorder.stop(); fail('RECORDING_EXPIRED'); }, 12000);
  signal.addEventListener('abort', cancel, { once: true });
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
  recorder.onerror = () => fail('RECORDING_FAILED');
  recorder.onstop = () => { if (settled) return; settled = true; cleanup(); if (cancelled) rejectAudio(new Error('CANCELLED')); else resolveAudio(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })); };
  try { recorder.start(); } catch { fail('RECORDING_FAILED'); throw new Error('RECORDING_FAILED'); }
  return { finish: () => { if (recorder.state !== 'inactive') recorder.stop(); return audio; }, cancel };
}

export async function verifyArchiveSpeaker(audio: Blob, csrf: string, signal: AbortSignal): Promise<boolean> {
  if (!audio.size || signal.aborted) throw new Error('RECORDING_FAILED');
  const body = new FormData();
  body.append('audio', audio, audio.type.includes('mp4') ? 'verification.m4a' : 'verification.webm');
  const response = await fetch(`${import.meta.env.VITE_VOICE_API_URL || '/voice-api'}/api/voice/verify-archive`, {
    method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': csrf }, body, signal,
  });
  if (response.status === 404) throw new Error('BACKEND_RESTART_REQUIRED');
  const result = await response.json().catch(() => null);
  if (response.ok && result?.success === true) return true;
  if (response.status === 403 && ['VOICE_NOT_VERIFIED', 'ARCHIVE_FORBIDDEN'].includes(result?.code)) return false;
  throw new Error('VERIFICATION_UNAVAILABLE');
}
