import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source = fs.readFileSync(new URL('../src/voiceCommand/verifyArchiveSpeaker.ts', import.meta.url), 'utf8').replace('import.meta.env.VITE_VOICE_API_URL', 'undefined');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { startArchiveRecording, verifyArchiveSpeaker } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
globalThis.window = globalThis;
let loud = false;
class AudioContextMock {
  constructor() { this.state = 'running'; }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(buffer) { buffer.fill(loud ? 0.1 : 0); } }; }
  async resume() {}
  async close() {}
}
globalThis.AudioContext = AudioContextMock;
let trackStops = 0;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => trackStops++ }] }) } } });
class Recorder {
  static isTypeSupported() { return true; }
  constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['sample']) }); this.onstop?.(); }
}
globalThis.MediaRecorder = Recorder;
const controller = new AbortController();
const recording = await startArchiveRecording(controller.signal);
const audio = await recording.finish();
assert.equal(await audio.text(), 'sample');
assert.equal(trackStops, 1);
const aborted = new AbortController();
const other = await startArchiveRecording(aborted.signal);
aborted.abort();
await assert.rejects(other.finish(), /CANCELLED/);
assert.equal(trackStops, 2);
loud = true;
const noiseAbort = new AbortController();
const waiting = startArchiveRecording(noiseAbort.signal);
setTimeout(() => noiseAbort.abort(), 100);
await assert.rejects(waiting, /CANCELLED/);
assert.equal(trackStops, 3);
loud = false;
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true }) });
assert.equal(await verifyArchiveSpeaker(audio, 'csrf', controller.signal), true);
globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ code: 'VOICE_NOT_VERIFIED' }) });
assert.equal(await verifyArchiveSpeaker(audio, 'csrf', controller.signal), false);
globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ code: 'CSRF_ORIGIN_REJECTED' }) });
await assert.rejects(verifyArchiveSpeaker(audio, 'csrf', controller.signal), /VERIFICATION_UNAVAILABLE/);
console.log('Archive recording, cancellation, and fail-closed verification passed.');
