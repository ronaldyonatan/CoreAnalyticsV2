import assert from 'node:assert/strict';
import { views, resolveQuestion } from '../src/executiveIntelligence/data/briefingAnalysis.ts';

for (const [key, view] of Object.entries(views)) {
  assert.ok(view.rows[view.focus], key);
  for (const r of view.rows) {
    if (r.next) {
      const total = views[r.next].total;
      assert.deepEqual([total.current, total.previous], [r.current, r.previous], r.label);
    }
  }
  if (view.balance) continue;
  for (const period of ['current', 'previous']) {
    const sum = view.rows.reduce((s, r) => s + (r.cost ? -1 : 1) * r[period], 0);
    assert.equal(sum, view.total[period], key + ' ' + period);
  }
}

const profit = resolveQuestion('Kenapa nett profitnya -42%?');
assert.deepEqual(profit, { key: 'profit', focus: 1 });
assert.equal(views.profit.total.change, -26893);
assert.equal(views.profit.rows[profit.focus].change, 30987);
const admin = resolveQuestion('Apa penyebabnya?', profit);
assert.deepEqual(admin, { key: 'admin', focus: 0 });
assert.equal(views.admin.rows[admin.focus].change, 23166);
for (const [q, expected] of [
  ['Kenapa beban keuangan meningkat?', 'Administrasi bank'],
  ['Kenapa LASIK turun?', 'LASIK'],
  ['Kenaikan pendapatan layanan terbesar?', 'Polyclinic'],
  ['Pendapatan di Sulawesi?', 'Sulawesi'],
  ['Bagaimana laba usaha Bali?', 'Bali'],
  ['IPO', 'Penerbitan saham baru'],
  ['Arus kas operasi', 'Dokter, pemasok & lainnya'],
  ['Beban penyusutan aset tetap', 'Penyusutan aset tetap'],
]) {
  const { key, focus } = resolveQuestion(q);
  assert.equal(views[key].rows[focus].label, expected, q);
}
for (const q of ['Pendapatan eliminasi', 'Prediksi laba 2027', 'Harga saham IPO', 'Siapa CEO?']) {
  assert.equal(resolveQuestion(q), undefined, q);
}
console.log('PASS', Object.keys(views).length, 'briefing views, reconciliations and Q&A');

import {answerFor,narrate} from '../src/executiveIntelligence/data/briefingAnswers.ts';
import {hospitals,eyes} from '../src/executiveIntelligence/data/briefingPeers.ts';
assert.deepEqual(hospitals.map(h=>[h.salesGrowth,h.profitGrowth,h.margin].map(v=>v.toFixed(1))),
  [['2.2','-42.2','5.2'],['11.3','22.0','8.9'],['7.2','6.7','25.4'],['4.4','-14.8','5.5']]);
const comparison=answerFor('Bagaimana perbandingan keuangan JEC dibandingkan dengan pesaing lainnya?');
assert.equal(comparison.key,'hospitals');
const partner=answerFor('Bagaimana dengan Mitra Keluarga?',comparison);
assert.equal(partner.focus,2);
assert.deepEqual(answerFor('Bagaimana marginnya?',partner),{key:'hospitals',metric:'margin',focus:2});
assert.equal(answerFor('Kalau labanya?',partner).metric,'profitGrowth');
assert.equal(answerFor('Bandingkan dengan klinik mata lainnya').key,'eyes');
assert.equal(answerFor('Bandingkan JEC dengan KMN').focus,2);
assert.equal(answerFor('SMEC').focus,3);
assert.equal(answerFor('Bandingkan EBITDA JEC dan Siloam'),undefined);
assert.equal(answerFor('Perbandingan dengan Hermina tahun 2024'),undefined);
assert.equal(answerFor('Kenapa laba bersih turun?',comparison).key,'profit');
for (const [key,view] of Object.entries(views)) {
  const story=narrate({key,focus:view.focus});
  assert.ok(story.length>100 && !/undefined|NaN/.test(story),key);
}
for (const who of ['jec','peer']) {
  const [prior,latest]=eyes[1].rows;
  assert.equal((100*(latest[who]/prior[who]-1)).toFixed(1),who==='jec'?'7.6':'11.5');
}
console.log('PASS financial and eye-care comparisons, follow-ups and narration');

import {trend,lasikStory,areas,sampleShare,providers,locations} from '../src/executiveIntelligence/data/lasik.ts';
const sector=answerFor('Apakah kompetitor menggerus LASIK JEC?');
assert.deepEqual(sector,{key:'lasikPeers',focus:0});
assert.equal(answerFor('Kinerja LASIK').key,'services');
assert.deepEqual(answerFor('Bagaimana pesaing di tiap kota?',answerFor('Kinerja LASIK')),sector);
for(const [i,area] of areas.entries()){
  const reply=answerFor('Bagaimana di '+area+'?',sector);
  assert.deepEqual(reply,{key:'lasikPeers',focus:i});
  assert.doesNotMatch(narrate(reply),/NaN|undefined/);
}
assert.equal(answerFor('bandingkan lasik JEC dan RS Mata Undaan').focus,3);
assert.deepEqual(answerFor('Perbandingan LASIK Jakarta dan Surabaya'),sector);
assert.deepEqual(answerFor('Bagaimana dengan Bali?',sector),sector);
assert.equal(answerFor('Laba usaha per wilayah',sector).key,'regions');
assert.equal(answerFor('Pesaing LASIK 2023'),undefined);
assert.equal(answerFor('Kenapa?',sector),undefined);
assert.deepEqual([locations,providers],[5,7]);

assert.equal(trend().bridge.q3.toFixed(1),'-6.4');
assert.equal(trend().bridge.share.toFixed(1),'86.2');
const next={end:'2027-03-31',values:{}};
assert.match(lasikStory(0,next),/belum tersedia/);
assert.equal(trend(next).pair,undefined);
next.values.lasik={current:120,previous:100};
assert.equal(trend(next).bridge,null);
assert.match(lasikStory(0,next),/naik 20,0/);
assert.equal(trend({...next,end:'2026-09-30'}).bridge,null);
assert.equal(sampleShare(['','10','10','20']),undefined);
assert.equal(sampleShare(['0','0','0','1']),undefined);
assert.equal(sampleShare(['12','-2','1','3']),undefined);
assert.deepEqual(sampleShare(['50','30','50','70']),{prior:50,current:30,delta:-20,opposite:true});
console.log('PASS LASIK network, cities, global context, reporting periods and sample shares');

import {branchComparison} from '../src/executiveIntelligence/data/branchComparisons.ts';
import {cities} from '../src/executiveIntelligence/data/lasik.ts';
// Per provider, [SMILE rates, LASIK rates]. A missing gap is distinct from an equal price.
const expectedGaps={
  Kedoya:[[[-2.5,1.5],[-6.05]],[[],[-3.05]],[[],[0]],[[undefined],[undefined]]],
  Menteng:[[[undefined,undefined],[-5]],[[],[-2]],[[],[1.05]],[[undefined],[undefined]]],
  Candi:[[[-2.1],[undefined]]],
  Java:[[[],[]],[[7],[undefined]],[[-1,3],[undefined]]],
  Orbita:[[[undefined],[undefined]]]
};
for(const c of cities)for(const site of c.sites){
  const answer=answerFor('Bandingkan LASIK JEC '+site+' dan pesaing');
  assert.equal(answer.site,site);
  assert.equal(areas[answer.focus],c.name);
  assert.equal(answerFor('Berapa selisih harga?',answer).site,site);
  const {groups,rows}=branchComparison(site,c.peers);
  assert.deepEqual(groups.map(g=>g.group),['SMILE','LASIK']);
  assert.deepEqual(rows.map(r=>r.cells.map(cell=>cell.map(item=>item.gap))),expectedGaps[site]);
  const story=narrate(answer);
  assert.ok(story.includes('JEC '+site));
  for(const row of rows)for(const [i,cell] of row.cells.entries())for(const {offer,gap} of cell){
    assert.ok(offer.method.includes(groups[i].group));
    if(!groups[i].reference||offer.basis==='promo')assert.equal(gap,undefined);
    if(gap<0)assert.ok(story.includes(offer.method+' di '+row.name));
  }
}
assert.equal(answerFor('Kalau Menteng?',sector).site,'Menteng');
console.log('PASS separate SMILE and LASIK references, multiple rates, estimates, archives, expired promos and missing data');

import {annualLasik,undaan,billions} from '../src/executiveIntelligence/data/lasik.ts';
import {branchRevenueSpec,readBranchTotals} from '../src/executiveIntelligence/data/lasikRevenue.ts';
const sales=answerFor('Berapa pendapatan LASIK JEC?');
assert.deepEqual(sales,{key:'lasikPeers',focus:0,revenue:true});
assert.match(narrate(sales),/85,238 miliar/);
assert.equal(billions(trend().pair.previous-trend().pair.current),'12,732');
assert.deepEqual([annualLasik.current,annualLasik.previous,undaan.value],[129.104,131.571,17.8]);
const java=answerFor('Omzet LASIK Surabaya tahun 2025');
assert.equal(java.focus,3);
assert.match(narrate(java),/17,8 miliar/);
const mentengRevenue=answerFor('pendapatannya?',answerFor('LASIK Menteng'));
assert.equal(mentengRevenue.site,'Menteng');
assert.equal(mentengRevenue.revenue,true);
assert.ok(!answerFor('tarifnya?',mentengRevenue).revenue);
assert.equal(answerFor('di Makassar?',mentengRevenue).revenue,true);
assert.doesNotMatch(narrate(mentengRevenue),/Undaan/);
assert.equal(answerFor('Pendapatan LASIK 2021'),undefined);
assert.equal(answerFor('Pendapatan LASIK global 2025'),undefined);
assert.doesNotMatch(lasikStory(0,{end:'2027-03-31',values:{}},undefined,true),/85,238/);
const query=branchRevenueSpec('test','2026-09-30');
assert.equal(query.dataset_kind,'STORED');
assert.throws(()=>branchRevenueSpec('test','2026-10-12'));
const fixture={source_kind:'PARQUET',is_sample:false,truncated:false,rows:[{dimension:'A',series:'annual',value:0}]};
assert.deepEqual(readBranchTotals(fixture),[{name:'A',annual:0}]);
for(const override of [{is_sample:true},{truncated:true},{source_kind:'DIRECT'},{rows:[...fixture.rows,...fixture.rows]}])
  assert.throws(()=>readBranchTotals({...fixture,...override}));
console.log('PASS LASIK revenue, periods, cities and incomplete snapshots');

import {patientSpec,patientRows,localRows,patientMix,patientPeriods,patientStory} from '../src/executiveIntelligence/data/lasikPatients.ts';
const patients=answerFor('Cora bagaimana growth jumlah pasien LASIK per cabang?');
assert.deepEqual(patients,{key:'lasikPeers',focus:0,patients:true});
assert.equal(answerFor('komposisi LASIK menyebar ke mana?').patients,true);
const cityPatients=answerFor('Surabaya',patients);
assert.equal(cityPatients.patients,true);
assert.equal(cityPatients.focus,3);
assert.ok(!answerFor('tarifnya',cityPatients).patients);
assert.ok(answerFor('omzet',cityPatients).revenue);
assert.equal(answerFor('jumlah pasien LASIK 2020'),undefined);
assert.equal(patientPeriods('2027-03-31').previous,'Jan–Mar 2026');
assert.throws(()=>patientSpec('test','2026-11-31'));
const spec=patientSpec('test','2026-09-30');
assert.equal(spec.dimension,'FasilitasJEC');
assert.equal(spec.panel.metrics[0].aggregate,'distinct');
const counts=(dimension,entries)=>entries.map((value,i)=>({dimension,series:'m'+i,value}));
const snapshot={...fixture,rows:[
  ...counts('A · JEC Java',[80,60,9,9,0,0]),
  ...counts('B · JEC Kedoya',[20,40,9,9,0,0]),
  ...counts('C · JEC Menteng',[70,15,9,7,0,0]),
  ...counts('D · JEC Candi',[4,10,9,9,1,0]),
  ...counts('E · Other',[0,0,9,9,0,0]),
]};
const byFacility=patientRows(snapshot,9);
assert.equal(byFacility.length,4);
assert.equal(byFacility[2].current,undefined);
assert.equal(byFacility[3].previous,undefined);
assert.throws(()=>patientRows({...snapshot,truncated:true},9));
assert.throws(()=>patientRows({...snapshot,rows:snapshot.rows.slice(1)},9));
const mix=patientMix(byFacility);
assert.equal(mix.paired,2);
assert.equal(mix.entries[0].yoy,-25);
assert.equal(mix.entries[1].delta,20);
assert.match(patientStory(mix),/Kedoya naik paling besar/);
const entries={'Surabaya|Ciputra SMG':['20','40'],'Surabaya|RS Mata Undaan':['99','']};
assert.equal(patientMix(localRows(byFacility,3,entries)).entries[0].delta,-20);
assert.equal(patientMix(localRows(byFacility,1,entries)).paired,1);
assert.equal(patientMix(localRows([],3,{'Surabaya|JEC Java':['0','5']})).entries[0].yoy,null);
console.log('PASS paired patient counts, incomplete months, duplicate groups, city boundaries, YoY and sample shifts');

import {parsePublic,publicPeriods,publicRows} from '../src/executiveIntelligence/data/lasikPublic.ts';
const perEye=answerFor('Cora berapa jumlah tindakan LASIK per mata jaringan JEC?');
assert.deepEqual(perEye,{key:'lasikPeers',patients:true,eyes:true,focus:0});
assert.ok(answerFor('Surabaya',perEye).eyes);
assert.ok(!answerFor('tarif LASIK per mata',perEye).patients);
assert.ok(!answerFor('jumlah pasien LASIK',perEye).eyes);
const publicAt='2026-12-17T09:00:00+07:00';
const scanned=['JEC','RS Mata Undaan'].map((provider,i)=>({provider,url:i?'https://rsmataundaan.co.id/':'https://jec.co.id/id',pages:2,status:'checked'}));
const observations=scanned.flatMap(({provider,url},i)=>[2024,2025].map((y,j)=>({provider,url,area:'Surabaya',unit:'eyes',end:y+'-12-31',count:100+i*50+j*20,verifiedAt:publicAt})));
const sampleFeed=parsePublic({schema:1,checkedAt:publicAt,nextCheck:publicAt,sources:scanned,records:observations});
assert.equal(publicPeriods(sampleFeed,3,'2026-09-30').pairedEyes,true);
assert.equal(publicPeriods(sampleFeed,1,'2026-09-30').pairedEyes,false);
assert.equal(publicRows(sampleFeed,3,'patients','2025-12-31')[1].current,undefined);
assert.equal(publicRows(sampleFeed,3,'eyes','2025-09-30')[1].current,undefined);
assert.equal(publicRows(sampleFeed,3,'eyes','2025-12-31')[1].current,170);
assert.equal(publicRows(sampleFeed,0,'eyes','2025-12-31')[0].current,8254);
assert.equal(publicRows(sampleFeed,0,'eyes','2025-12-31')[1].current,undefined);
for(const bad of [{count:1.2},{area:'Kediri'},{unit:'cases'},{url:'https://jec.co.id.evil.invalid/'},{end:'2024-03-30'}]){
  assert.throws(()=>parsePublic({...sampleFeed,records:[{...observations[0],...bad}]}));
}
assert.throws(()=>parsePublic({...sampleFeed,records:observations.concat(observations)}));
assert.equal(publicPeriods({...sampleFeed,records:observations.slice(0,3)},3,'2026-09-30').pairedEyes,false);
console.log('PASS LASIK public volume, matched years, unit, region, URLs and voice intent');

import {reports,snecFees,snecAudit,worldRegions} from '../src/executiveIntelligence/data/lasikGlobal.ts';
const world=answerFor('Cora bandingkan LASIK JEC per benua');
assert.deepEqual(world,{key:'lasikPeers',focus:areas.indexOf('Global')});
assert.deepEqual(answerFor('Bandingkan semua penyedia',{...world,continent:'Eropa'}),world);
assert.match(narrate(world),/Aier dan EuroEyes/);
assert.deepEqual(worldRegions,['Asia','Hong Kong','Asia Tenggara','Eropa']);
assert.deepEqual(reports.Eropa.rows.map(r=>r.rate),[19.3,3.1]);
assert.equal(reports.Asia.rows[0].rate,6.32);
assert.equal(reports['Hong Kong'].rows[0].rate.toFixed(1),'12.9');
assert.equal(reports.JEC.rows[0].rate.toFixed(1),'-15.5');
for(const {rows} of Object.values(reports)){
  assert.ok(rows.length>0);
  assert.ok(rows.every(row=>row.url.startsWith('https://')&&row.months===rows[0].months&&row.business===rows[0].business));
}
for(const name of ['Asia Tenggara','Singapura','Singapore','ASEAN','Southeast Asia','SNEC','Singapore National Eye Center','Singapore National Eye Centre']){
  const view=answerFor('Bandingkan LASIK JEC dengan '+name);
  assert.equal(view.continent,'Asia Tenggara');
  assert.equal(view.focus,world.focus);
  const follow=answerFor('Berapa pendapatannya?',view);
  assert.equal(follow.continent,view.continent);
  assert.match(narrate(follow),/belum menemukan pendapatan/);
  assert.doesNotMatch(narrate(follow),/6,346|59,667|3,9 persen/);
  assert.equal(answerFor('Kalau Asia?',follow).continent,'Asia');
}
assert.equal(answerFor('Berapa tarif SNEC?').snecTopic,'fees');
assert.match(narrate(answerFor('Tarif LASIK Xtra SNEC')),/Xtra.*2560/);
assert.equal(answerFor('Pasien LASIK SNEC tahun 2014').snecTopic,'audit');
assert.equal(answerFor('Pasien LASIK SNEC tahun 2026'),undefined);
assert.equal(answerFor('Pendapatan LASIK Singapura 2023'),undefined);
assert.deepEqual([snecAudit.year,snecAudit.patients,snecAudit.eyes],[2014,645,1276]);
assert.deepEqual(snecFees.map(r=>[r.consultant,r.senior]),[[1940.2,2049.2],[2560,2899.4]]);
for(const name of ['ISEC','Australia','Amerika Selatan','Afrika','Amerika Utara']){
  assert.equal(answerFor('Pendapatan LASIK '+name,world),undefined);
}
console.log('PASS LASIK scopes, sources, SNEC tariffs, audit and speech limits');
