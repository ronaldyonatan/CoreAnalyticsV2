import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {comparison, latestDeck, liveQuestion, readFeed, updated, codes} from '../src/executiveIntelligence/data/idx.ts';
import {hospitals} from '../src/executiveIntelligence/data/briefingPeers.ts';

const feed=readFeed(JSON.parse(readFileSync(new URL('../../.release-backups/idx-local/idx.json',import.meta.url))));
for(const h of hospitals){
  const r=feed.reports[h.ticker];
  if(!updated(feed,h.ticker)){
    for(const k of ['revenue','profit','admin'])assert.deepEqual(r.values[k],{current:h[k].current,previous:h[k].previous});
  }
}
const synthetic=structuredClone(feed);
const next=synthetic.reports.JECX;
next.end='2027-03-31';
next.sha256='1'.repeat(64);
next.values.profit.current=110;
next.values.profit.previous=100;
assert.ok(updated(synthetic,'JECX'));
const deck=latestDeck(next);
assert.equal(deck.scenes.length,6);
assert.equal(deck.periodLabel,'3M 2027');
assert.match(deck.scenes[0].narration,/naik 10,0 persen/);
assert.ok(!JSON.stringify(deck).includes('42,2 persen'));
assert.ok(liveQuestion(synthetic,'kenapa laba bersih turun').story.includes('naik 10,0'));
for(const code of codes.slice(1))synthetic.reports[code].end='2026-12-31';
const mismatch=comparison(synthetic,'profitGrowth',0);
assert.equal(comparison(synthetic,'profitGrowth',1).links[0].ticker,'SILO');
assert.equal(mismatch.rows.length,1);
assert.match(mismatch.note,/SILO/);
synthetic.reports.SILO.end=next.end;
assert.equal(comparison(synthetic,'margin',1).rows.length,2);
delete next.values.lasik;
assert.equal(liveQuestion(synthetic,'lasik'),undefined);
console.log('PASS IDX feed, new period, narration and partial peer publication');
