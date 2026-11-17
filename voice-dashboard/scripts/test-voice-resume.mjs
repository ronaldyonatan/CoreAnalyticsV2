import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const dataUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`;
const reactMock = dataUrl('export const useState = value => [value, () => {}]; export const useRef = value => ({current:value}); export const useCallback = fn => fn; export const useEffect = () => {};');
const langMock = dataUrl('export default () => ({ language: "id" });');
const specialMock = dataUrl('export const selectCoraTranscript = values => values[0];');
const source = fs.readFileSync(new URL('../src/hooks/useVoiceCommand.ts', import.meta.url), 'utf8')
  .replace("'react'", JSON.stringify(reactMock))
  .replace("'../onboarding/spotlightLanguage'", JSON.stringify(langMock))
  .replace("'../voiceCommand/specialArchive'", JSON.stringify(specialMock));
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { useVoiceCommand } = await import(dataUrl(compiled));
const instances = [];
class Recognition {
  constructor() { this.starts = 0; this.aborts = 0; instances.push(this); }
  start() { this.starts++; }
  abort() { this.aborts++; }
}
globalThis.window = { SpeechRecognition: Recognition };
const voice = useVoiceCommand();
voice.startListening();
assert.equal(instances.length, 1);
const staleEnd = instances[0].onend;
voice.pauseListening();
assert.equal(instances[0].aborts, 1);
voice.resumeListening();
assert.equal(instances.length, 2);
staleEnd();
assert.equal(instances[0].starts, 1, 'an old recognition callback must not restart');
voice.stopListening();
voice.resumeListening();
assert.equal(instances.length, 2, 'explicitly turning voice off must prevent automatic restart');
console.log('Voice pause, resume, stale callback and explicit stop passed.');
