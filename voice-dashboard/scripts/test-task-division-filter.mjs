import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/enterpriseArchitecture/taskDivisionFilter.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { taskDivisionFilter } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const tasks = [
  { id: 'a', division: 'IT' }, { id: 'b', division: 'Procurement' },
  { id: 'c', parentId: 'a', division: 'Procurement' },
  { id: 'd', parentId: 'b', division: ' it ' }, { id: 'e', division: '  ' },
];
const ids = division => taskDivisionFilter(tasks, division).ordered.map(t => t.id);
assert.deepEqual(ids(null), ['a', 'c', 'b', 'd', 'e']);
assert.deepEqual(ids('procurement'), ['c', 'b']);
assert.deepEqual(ids('it'), ['a', 'd']);
assert.deepEqual(ids('tanpa divisi'), ['e']);
assert.deepEqual(ids('missing'), ids(null));
assert.equal(taskDivisionFilter(tasks, 'missing').active, null);
assert.deepEqual(taskDivisionFilter([], 'it').ordered, []);
assert.deepEqual(taskDivisionFilter(tasks, 'it').options.map(([, label]) => label), ['IT', 'Procurement', 'Tanpa divisi']);
assert.equal(taskDivisionFilter(tasks, 'it').byId.get('b'), tasks[1]);
console.log('Task division filter OK');
