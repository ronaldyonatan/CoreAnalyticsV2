import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/enterpriseArchitecture/taskDetails.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { plainTaskDocument, taskDocument, boardBlock, boardsInDocument, spreadsheetTable, taskMentions, attachFiles, workspaceUpload, commentText, canQueueComment, driveLinkType } =
  await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

const legacy = plainTaskDocument('Pertama\r\n\n<b>tetap teks</b>');
assert.equal(legacy.content.length, 3);
assert.deepEqual(legacy.content[2].content[0], { type: 'text', text: '<b>tetap teks</b>' });
const boards = ['a','b'].map(id => ({ id, title: 'Papan ' + id, shapes: [] }));
const migrated = taskDocument({ details: legacy, whiteboards: boards });
assert.deepEqual(migrated.content, [...legacy.content, boardBlock('a'), boardBlock('b'), { type: 'paragraph' }]);
assert.equal(legacy.content.length, 3);
assert.equal(taskDocument({ details: migrated, whiteboards: boards }), migrated);
assert.deepEqual(taskDocument({ whiteboards: [boards[0]] }).content, [boardBlock('a'), { type: 'paragraph' }]);
const nested = { type: 'doc', content: [{ type: 'blockquote', content: [boardBlock('b')] }] };
assert.deepEqual(boardsInDocument(nested, boards), [boards[1]]);
assert.deepEqual(taskDocument({ details: nested, whiteboards: boards }).content,
  [...nested.content, boardBlock('a'), { type: 'paragraph' }]);
assert.deepEqual(boardsInDocument(legacy, boards), []);
assert.deepEqual(boardsInDocument(migrated, boards), boards);
const table = spreadsheetTable('Nama\tNilai\r\n<i>\t0\r\n');
assert.equal(table.content[0].content[0].type, 'tableHeader');
assert.equal(table.content[1].content[0].content[0].content[0].text, '<i>');
assert.equal(table.content[1].content[1].content[0].content[0].text, '0');
assert.equal(spreadsheetTable('Rincian\tdata\nCatatan'), null);
assert.equal(spreadsheetTable('Catatan singkat'), null);
const mention = (kind, id) => ({ type: 'projectMention', attrs: { kind, id, label: 'Same' } });
assert.deepEqual(taskMentions({ type: 'doc', content: [
  { type: 'paragraph', content: [mention('task', 'a'), mention('task', 'a')] },
  { type: 'table', content: [{ type: 'tableRow', content: [
    { type: 'tableCell', content: [{ type: 'paragraph', content: [mention('meeting', 'b'), mention('document', 'c')] }] },
  ] }] },
] }), { tasks: new Set(['a']), records: new Set(['b', 'c']) });

const file = new File(['sensitive contents'], 'Hasil Uji.pdf');
const attachments = attachFiles([], [file]);
const state = { projectTasks: { p: [{ id: 'task', attachments }] } };
const upload = workspaceUpload(state, 2);
assert.ok(upload.body instanceof FormData);
assert.equal(await upload.body.get(attachments[0].id).text(), 'sensitive contents');
assert.deepEqual(JSON.parse(await upload.body.get('workspace').text()), { state, revision: 2 });
assert.ok(workspaceUpload(state, 2).body instanceof FormData, 'retry must include the file');
assert.equal(typeof workspaceUpload({ projectTasks: {} }, 2).body, 'string');
upload.confirm();
const later = workspaceUpload(state, 3);
assert.equal(typeof later.body, 'string');
assert.ok(!later.body.includes('sensitive contents'));
assert.throws(() => attachFiles([], [new File([], 'empty.txt')]), /size/);
assert.throws(() => attachFiles([], [new File(['bad'], 'image.svg')]), /name/);
assert.throws(() => attachFiles([], [new File(['bad'], '../image.jpg')]), /name/);
assert.throws(() => attachFiles([], Array(21).fill(file)), /count/);
assert.throws(() => attachFiles([], [{ name: 'large.txt', size: 10485761 }]), /size/);
console.log('PASS legacy task text, nested mentions, attachment validation, retries and JSON isolation');

const commentSource = await readFile(new URL('../src/enterpriseArchitecture/taskComments.ts', import.meta.url), 'utf8');
const commentCode = ts.transpileModule(commentSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { commentParts, commentTrigger, projectPeople, projectReferences, mentionResults, adjacentKind } =
  await import('data:text/javascript;base64,' + Buffer.from(commentCode).toString('base64'));
assert.equal(commentTrigger('person@example.com', 19), null);
assert.equal(commentTrigger('cek https://cora.local/a', 25), null);
assert.equal(commentTrigger('01/12', 6), null);
assert.deepEqual(commentTrigger('cek /file', 10), {symbol: '/', query: 'file', from: 5, to: 10});
assert.deepEqual(commentTrigger('cek @SOP Uji', 13), {symbol: '@', query: 'sop uji', from: 5, to: 13});
assert.deepEqual(projectPeople({pic: 'Rina', roles: [{pic: 'Rina'}]}, [{pic: 'Rina', picUserId: 'user-1'}], [], {name: 'Rina'}),
  [{kind: 'person', id: 'user-1', label: 'Rina'}]);
const people = projectPeople({pic: 'Rina'}, [], [], {name: 'Rina'}, [{name: 'Rina', userId: 'member'}]);
assert.deepEqual(people, [{kind: 'person', id: 'member', label: 'Rina'}]);
const options = projectReferences('current', [
  {id: 'current', name: 'Current task', whiteboards: boards},
  {id: 'prior', name: 'Review', activityLog: [{at: '2026-11-30'}]},
  {id: 'new', name: 'Design', pic: 'Rina', status: 'doing', comments: [{at: '2026-12-01'}]},
], [{id: 'd', kind: 'document', title: 'SOP'}, {id: 'm', kind: 'meeting', title: 'Kickoff'}], people);
const taskResults = mentionResults(options, '', undefined, 'task');
assert.deepEqual(taskResults.items.map(item => item.mention.id), ['new', 'prior']);
assert.equal(taskResults.items[0].pic, 'Rina');
assert.equal(taskResults.items[0].status, 'doing');
assert.equal(mentionResults(options, ' SOP ', undefined, 'task').kind, 'document');
assert.equal(mentionResults(options, 'kick', undefined, 'person').kind, 'meeting');
assert.deepEqual(mentionResults(options, 'SOP', 'person', 'task').items, []);
assert.equal(mentionResults(options, 'Papan b', 'whiteboard', 'task').items[0].board, boards[1]);
assert.equal(adjacentKind('person', 'ArrowLeft'), 'whiteboard');
assert.equal(adjacentKind('whiteboard', 'ArrowRight'), 'person');
assert.deepEqual(taskMentions({type: 'doc', content: [mention('person', 'member'), mention('whiteboard', 'a')]},
  [{parts: [{kind: 'whiteboard', id: 'b', label: 'Board'}]}]), { tasks: new Set(), records: new Set() });
console.log('PASS project mention categories, search, ordering, team identities and related item filtering');
const drive = { url: 'https://docs.google.com/spreadsheets/d/Example-123/edit?resourcekey=0-abc#gid=71', label: 'Anggaran' };
assert.equal(driveLinkType(drive.url), 'Google Sheets');
assert.equal(driveLinkType('https://drive.google.com/file/d/demo_1/view?usp=sharing'), 'Google Drive');
assert.equal(driveLinkType('https://drive.google.com/drive/u/0/folders/demo'), 'Google Drive');
assert.equal(driveLinkType('https://drive.google.com/open?id=demo'), 'Google Drive');
assert.equal(driveLinkType('https://docs.google.com/presentation/u/1/d/slides/edit'), 'Google Slides');
for (const url of ['javascript:alert(0)', 'http://drive.google.com/file/d/demo', 'https://evil.example@drive.google.com/file/d/id',
  'https://docs.google.com.example.com/document/d/id', 'https://drive.google.com/open?id=', 'https://drive.google.com/drive/my-drive',
  drive.url + ' '.repeat(2), drive.url + 'x'.repeat(2048)]) assert.equal(driveLinkType(url), null);
const driveDoc = { type: 'doc', content: [{ type: 'paragraph', content: [
  { type: 'text', text: 'Baca ' }, { type: 'driveLink', attrs: drive }, { type: 'text', text: ' dulu' },
] }] };
const links = commentParts(driveDoc);
assert.deepEqual(links, ['Baca ', {kind: 'gdrive', ...drive}, ' dulu']);
assert.equal(commentText(links), 'Baca Anggaran dulu');
assert.deepEqual(taskMentions(driveDoc, [{parts: links}]), {tasks: new Set(), records: new Set()});
assert.equal(typeof workspaceUpload({projectTasks: {p: [{details: driveDoc, comments: [{parts: links}]}]}}, 1).body, 'string');
console.log('PASS Drive share links, labels, URL filtering and comment persistence without uploads');
const [chatFile] = attachFiles([], [file]);
const parts = commentParts({ type: 'doc', content: [{ type: 'paragraph', content: [
  {type: 'text', text: ' Cek '}, mention('task', 'a'), {type: 'hardBreak'}, mention('person', 'p'),
  {type: 'text', text: ' '}, {type: 'commentFile', attrs: {file: chatFile}}, {type: 'text', text: ' '}, mention('document', 'b'),
] }] });
assert.equal(commentText(parts), 'Cek @Same\n@Same Hasil Uji.pdf @Same');
const comments = [{id: 'old', text: 'teks lama'}, {id: 'new', text: commentText(parts), parts}];
assert.deepEqual(taskMentions({type: 'doc', content: [mention('task', 'a'), mention('meeting', 'c')]}, comments),
  {tasks: new Set(['a']), records: new Set(['b', 'c'])});
const thread = {projectTasks: {p: [{id: 't', comments}]}};
assert.ok(canQueueComment(thread.projectTasks.p, parts));
const fullBatch = Array.from({length: 3}, () => ({kind: 'file', file: {size: 10485760}}));
assert.equal(canQueueComment(thread.projectTasks.p, fullBatch), false);
const message = workspaceUpload(thread, 4);
assert.equal(await message.body.get(chatFile.id).text(), 'sensitive contents');
assert.ok(!(await message.body.get('workspace').text()).includes('sensitive contents'));
assert.ok(workspaceUpload(thread, 4).body instanceof FormData);
message.confirm();
assert.ok(canQueueComment(thread.projectTasks.p, fullBatch));
assert.equal(typeof workspaceUpload(thread, 5).body, 'string');
console.log('PASS inline task comments, mention links, shortcuts, file upload and retry');
