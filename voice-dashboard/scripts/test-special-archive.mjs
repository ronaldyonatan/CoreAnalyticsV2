import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const registry = compile(fs.readFileSync(new URL('../src/voiceCommand/voiceCommandRegistry.ts', import.meta.url), 'utf8'));
const registryUrl = `data:text/javascript;base64,${Buffer.from(registry).toString('base64')}`;
const { resolveVoiceCommand, GLOBAL_VOICE_COMMANDS, VOICE_COMMAND_GUIDE } = await import(registryUrl);
for (const [phrase, id] of [
  ['tolong akses daily tracking', 'nav_daily_tracking'],
  ['tolong akses company performance', 'nav_company_performance'],
  ['tolong akses data studio', 'nav_data_studio'],
  ['bagaimana kabar JEC hari ini', 'nav_executive_briefing'],
]) assert.equal(resolveVoiceCommand(phrase, GLOBAL_VOICE_COMMANDS)?.id, id, phrase);
assert.equal(VOICE_COMMAND_GUIDE.find(command => command.id === 'nav_executive_briefing')?.routeKey, 'executive_briefing');
const source = fs.readFileSync(new URL('../src/voiceCommand/specialArchive.ts', import.meta.url), 'utf8').replace("'./voiceCommandRegistry'", JSON.stringify(registryUrl));
const { isCoraWakePhrase, isCoraWakeOnly, isArchive101Command, isIncompleteArchiveCommand, selectCoraTranscript } = await import(`data:text/javascript;base64,${Buffer.from(compile(source)).toString('base64')}`);
for (const phrase of ['Hey Cora', 'Hei Kora', 'Hey Quora', 'Hi core a', 'Hey Core', 'Cora']) assert.equal(isCoraWakePhrase(phrase), true, phrase);
for (const phrase of ['Hey Cora', 'Hei Kora', 'Cora']) assert.equal(isCoraWakeOnly(phrase), true, phrase);
for (const phrase of ['Hey Cora buka arsip 102', 'buka arsip 101']) assert.equal(isCoraWakeOnly(phrase), false, phrase);
for (const phrase of ['coral reef', 'core analytics', 'buka arsip 101']) assert.equal(isCoraWakePhrase(phrase), false, phrase);
for (const phrase of ['tolong buka arsip nomor satu nol satu', 'buka arsip 101', 'open archive one zero one', 'buka arsip nomor seratus satu', 'buka arsip 1 nol 1', 'buka arsip 1 01', 'open archive one hundred and one', 'arsip nomor 101']) assert.equal(isArchive101Command(phrase), true, phrase);
for (const phrase of ['buka arsip 102', 'buka 101', 'executive briefing']) assert.equal(isArchive101Command(phrase), false, phrase);
assert.equal(selectCoraTranscript(['Hey Cora', 'tolong buka arsip nomor 101']), 'tolong buka arsip nomor 101');
assert.equal(selectCoraTranscript(['Hey Cora', 'arsip nomor satu nol']), 'arsip nomor satu nol');
for (const phrase of ['tolong buka arsip', 'buka arsip satu', 'buka arsip satu nol']) assert.equal(isIncompleteArchiveCommand(phrase), true, phrase);
assert.equal(isIncompleteArchiveCommand('buka arsip 102'), false);
assert.equal(isArchive101Command('tolong buka arsip' + ' ' + 'satu nol satu'), true);
console.log('Cora archive wake and command matching passed.');
