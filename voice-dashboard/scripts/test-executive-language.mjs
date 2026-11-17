import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, dependencies = {}, globals = {}) {
  const js = ts.transpile(fs.readFileSync(path, 'utf8'), {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2020});
  const exports = {};
  vm.runInNewContext(js, {exports, require:name => {
    if (!(name in dependencies)) throw new Error(`Unexpected import ${name}`);
    return dependencies[name];
  }, ...globals});
  return exports;
}
const formatters = load('src/executiveIntelligence/utils/formatters.ts');
const {jecQ3_2026} = load('src/executiveIntelligence/data/jecQ3_2026.ts');
const {createJecExecutiveBriefing} = load('src/executiveIntelligence/briefings/jecExecutiveQ3_2026.ts', {'../utils/formatters':formatters});
const id = createJecExecutiveBriefing(jecQ3_2026, 'id');
const en = createJecExecutiveBriefing(jecQ3_2026, 'en');
assert.equal(en.scenes.length, id.scenes.length);
for (let i=0;i<id.scenes.length;i++) {
  assert.equal(en.scenes[i].id,id.scenes[i].id);
  assert.equal(en.scenes[i].narrationSegments.length,id.scenes[i].narrationSegments.length);
  assert.deepEqual(JSON.parse(JSON.stringify(en.scenes[i].narrationSegments.map(s=>s.highlightKeys))), JSON.parse(JSON.stringify(id.scenes[i].narrationSegments.map(s=>s.highlightKeys))));
}
assert.match(en.scenes[1].narration, /Revenue reached approximately 707 billion rupiah/);
assert.match(id.scenes[1].narration, /Pendapatan mencapai sekitar 707 miliar rupiah/);

let spoken;
const synth = {getVoices:()=>[{lang:'id-ID',name:'Indonesian'}, {lang:'en-US',name:'English'}], cancel(){}, resume(){}, speak(value){spoken=value;value.onstart?.();value.onend?.();}};
class Utterance { constructor(text) { this.text=text; } }
const {speakFriday} = load('src/executiveIntelligence/engine/speech.ts', {}, {window:{speechSynthesis:synth,setTimeout}, SpeechSynthesisUtterance:Utterance});
await speakFriday('Hello', {lang:'en-US'});
assert.equal(spoken.lang, 'en-US');
assert.equal(spoken.voice.lang, 'en-US');
await speakFriday('Halo', {lang:'id-ID'});
assert.equal(spoken.lang, 'id-ID');
assert.equal(spoken.voice.lang, 'id-ID');
console.log('Executive narration language, figures, highlights and voice selection passed.');
