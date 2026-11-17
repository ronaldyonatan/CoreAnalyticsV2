import assert from 'node:assert/strict';
import { containsCoraWakeWord, speechTranscriptAlternatives } from '../src/voiceCommand/voiceCommandRegistry.ts';

for (const phrase of ['Hey Cora', 'Hei Kora', 'Hey Quora', 'Hi core a', 'Hey Core', 'Hey Kara']) {
  assert.equal(containsCoraWakeWord(phrase), true, phrase);
}
for (const phrase of ['coral reef', 'decorate', 'core analytics', 'hey core analytics', 'kara', 'Friday']) {
  assert.equal(containsCoraWakeWord(phrase), false, phrase);
}
const results = [[{transcript: 'hey coral'}, {transcript: 'hey cora'}]];
assert.equal(speechTranscriptAlternatives(results).find(containsCoraWakeWord), 'hey cora');
assert.deepEqual(speechTranscriptAlternatives([]), []);
console.log('Cora wake-word alternatives passed.');
