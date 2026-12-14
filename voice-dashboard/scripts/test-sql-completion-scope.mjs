import assert from 'node:assert/strict';
import { qualifierAtCursor, relationForQualifier } from '../src/dataStudio/sqlCompletionScope.ts';

const query = 'SELECT a.Heal, b.id FROM "BI_DailyTracking" a JOIN [dbo].[Patient] AS b ON a.id=b.id';
assert.deepEqual(relationForQualifier(query, 'a'), {schema: undefined, table: 'BI_DailyTracking'});
assert.deepEqual(relationForQualifier(query, 'B'), {schema: 'dbo', table: 'Patient'});
assert.equal(qualifierAtCursor('SELECT a.heal'), 'a');
assert.equal(qualifierAtCursor('SELECT [b].'), 'b');
assert.equal(relationForQualifier("SELECT 'FROM Wrong a' FROM dbo.RightTable a -- JOIN Nope b", 'b'), null);
assert.equal(relationForQualifier('SELECT * FROM dbo.One a JOIN dbo.Two a ON 1=1', 'a'), null);
assert.deepEqual(relationForQualifier('SELECT * FROM dbo.Patient WHERE id=1', 'Patient'), {schema: 'dbo', table: 'Patient'});
console.log('SQL alias completion scope: OK');
