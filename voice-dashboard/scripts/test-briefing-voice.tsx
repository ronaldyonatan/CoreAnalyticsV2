import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ExecutiveBriefing from '../src/executiveIntelligence/components/ExecutiveBriefing';
import { useVoiceCommand, type LocalVoiceCommands } from '../src/hooks/useVoiceCommand';

let current: MockMic | undefined;
let globalCommands = 0;
let spoken = '';
class MockMic {
  onstart?: () => void;
  onresult?: (e:unknown) => void;
  start() {
    if (current) throw Error('duplicate microphone');
    current = this;
    this.onstart?.();
  }
  abort() { if(current === this) current = undefined; }
}
Object.defineProperty(window,'SpeechRecognition',{value:MockMic});
Object.defineProperty(navigator,'permissions',{value:{query:async()=>new EventTargetWithPermission()}});
class EventTargetWithPermission extends EventTarget {state='granted'}
Object.defineProperty(window,'speechSynthesis',{value:{
  cancel(){},resume(){},getVoices:()=>[{lang:'id-ID',name:'test'}],
  speak(u:SpeechSynthesisUtterance){spoken=u.text;setTimeout(()=>u.onend?.(new Event('end') as SpeechSynthesisEvent),350)}
}});
Object.defineProperty(window,'SpeechSynthesisUtterance',{value:class {constructor(public text:string){}}});
window.addEventListener('coa-voice-command',()=>globalCommands++);
function Fixture(){
  const [commands,register]=useState<LocalVoiceCommands>();
  const [status,setStatus]=useState('idle');
  const voice=useVoiceCommand({suspended:!commands,localCommands:commands,onStatusChange:setStatus});
  useEffect(()=>{ if(commands)voice.resumeListening(); },[commands,voice.resumeListening]);
  return <ExecutiveBriefing voice={{...voice,status,register}}/>;
}
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const assert=(ok:unknown,label:string)=>{if(!ok)throw Error(label)};
const visible=(text:string)=>document.body.innerText.includes(text);
function checkQuestionWidth(){
  for(const selector of ['.ebi5-viewport','.briefing-qa','.bq-stage','.bq-focus','.bq-controls nav','.bq-controls form']){
    const panel=document.querySelector<HTMLElement>(selector);
    if(panel)assert(panel.scrollWidth<=panel.clientWidth+1,selector+' exceeds available width');
  }
  for(const button of document.querySelectorAll('.briefing-qa header button,.bq-controls button')){
    assert(button.getBoundingClientRect().right<=window.innerWidth+1,'clipped '+button.textContent);
  }
}
function click(label:string){
  const el=[...document.querySelectorAll('button')].find(b=>b.textContent?.includes(label));
  if(!el)throw Error('Missing '+label);
  el.click();
}
function say(transcript:string){
  if(!current)throw Error('No listener for '+transcript);
  current.onresult?.({results:[[{transcript}]],resultIndex:0});
}
async function test(){
  const root=createRoot(document.querySelector('#root')!);
  root.render(<StrictMode><Fixture/></StrictMode>);
  await wait(350);
  click('MULAI');
  await wait(300);
  assert(!current,'Mic during presentation');
  click('STOP');
  await wait(1500);
  say('kenapa laba turun');
  await wait(100);
  assert(!document.querySelector('.briefing-qa'),'accidental wake');
  say('Tanya Kora');
  await wait(200);
  assert(document.querySelector('.briefing-qa'),'voice open');
  checkQuestionWidth();
  say('kenapa nett profit turun 42 persen');
  await wait(150);
  assert(!current && spoken.includes('administrasi') && visible('Umum & administrasi'),'profit, speech and mic pause');
  checkQuestionWidth();
  await wait(1600);
  say('buka rincian');
  await wait(1600);
  assert(visible('Gaji & tunjangan'),'detail');
  say('kembali ke briefing');
  await wait(150);
  assert(!document.querySelector('.briefing-qa'),'return');
  click('MULAI');
  await wait(1000);
  assert(!current,'Mic during replay');
  for(let i=0;i<55 && !visible('SELESAI');i++) await wait(1000);
  assert(visible('SELESAI'),'natural completion');
  await wait(1500);
  say('Hey Cora, bagaimana LASIK?');
  await wait(1700);
  assert(visible('LASIK turun paling besar'),'direct question');
  await wait(21000);
  say('Beban keuangan');
  await wait(200);
  assert(visible('LASIK turun paling besar'),'wake needed after timeout');
  say('CORA beban keuangan');
  await wait(1800);
  assert(visible('Administrasi bank'),'wake after timeout');
  say('Cora bandingkan pertumbuhan JEC dengan Hermina');
  await wait(1800);
  assert(visible('2,2 poin persentase') && visible('Mitra Keluarga') && spoken.includes('Hermina'),'hospital comparison');
  checkQuestionWidth();
  say('Bagaimana marginnya?');
  await wait(1800);
  assert(visible('0,3 poin persentase') && spoken.includes('margin laba induk'),'margin follow-up');
  say('Bagaimana dengan rumah sakit mata lainnya?');
  await wait(1800);
  assert(visible('Undaan') && spoken.includes('sebelum honor dokter'),'eye comparison');
  checkQuestionWidth();
  say('Cicendo');
  await wait(1800);
  assert(visible('11,5%') && spoken.includes('2024'),'eye growth');
  say('Cora apakah pesaing menggerus LASIK JEC?');
  await wait(1800);
  assert(visible('86,2%') && spoken.includes('belum membuktikan'),'LASIK network');
  checkQuestionWidth();
  say('Bagaimana di Surabaya?');
  await wait(1800);
  assert(visible('National Eye Center')&&spoken.includes('Undaan')&&!visible('Kebon Jeruk'),'LASIK city');
  (document.querySelector('.ls-volume summary') as HTMLElement).click();
  const inputs=document.querySelectorAll<HTMLInputElement>('.ls-counts input');
  inputs.forEach((el,i)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,['50','30','50','70'][i]);
    el.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await wait(150);
  assert(visible('-20,0 poin persentase'),'LASIK simulation');
  assert(visible('↓ Lebih murah') && visible('Rp33 jt') && spoken.includes('lebih murah 1 juta rupiah dari JEC Java') && spoken.includes('belum membuktikan pasien berpindah'),'Java price comparison');
  const partner=document.querySelector('.ls-volume select') as HTMLSelectElement;
  partner.value='RS Mata Undaan';
  partner.dispatchEvent(new Event('change',{bubbles:true}));
  await wait(150);
  assert(visible('Lengkapi empat angka')&&inputs[0].value==='50','separate simulation per competitor');
  click('Omzet');
  await wait(150);
  assert(visible('omzet dalam juta rupiah')&&!inputs[0].value,'separate simulation per metric');
  say('Secara global');
  await wait(1800);
  const bars=()=>document.querySelectorAll('.ls-world-row .bq-track i');
  assert(bars().length===5&&visible('-15,5%')&&visible('+19,3%')&&visible('Apr–Sep')&&visible('Sumber dan batasan data')&&!visible('Amerika Selatan')&&spoken.includes('EuroEyes'),'global overview');
  checkQuestionWidth();
  assert(bars()[0].classList.contains('loss')&&bars()[1].classList.contains('gain'),'diverging growth');
  const highlighted=()=>document.querySelectorAll('.ls-world-row[data-focus=true]');
  assert(!document.querySelector('.ls-panel nav')&&visible('Rp59,667 miliar')&&visible('HK$62,0 juta')&&visible('CNY 4,909 miliar'),'no tabs, all amounts visible');
  assert(document.querySelectorAll('.ls-world-row a[href^="https://"]').length===5,'source per provider');
  click('JEC · Indonesia');await wait(1400);
  assert(visible('Pendapatan LASIK JEC')&&bars().length===5,'JEC detail beside chart');
  say('Bagaimana di Eropa?');await wait(1500);
  assert(visible('EuroEyes · Jerman')&&visible('+19,3%')&&visible('-15,5%')&&spoken.includes('Inggris')&&highlighted().length===2,'Europe and JEC');
  say('Berapa pendapatannya?');await wait(1500);
  assert(visible('HK$62,0 juta')&&visible('Rp59,667 miliar')&&spoken.includes('Jerman')&&bars().length===5,'European revenue with JEC');
  click('Aier Eye Hospital');await wait(1500);
  assert(highlighted()[0]?.textContent?.includes('4,909')&&bars().length===5,'Aier highlighted');
  click('Clarity Medical');await wait(1400);
  assert(highlighted()[0]?.textContent?.includes('Apr–Sep')&&bars().length===5,'Clarity highlighted');
  click('Asia Tenggara');await wait(1600);
  assert(visible('Singapore National Eye Centre')&&visible('S$1.940,20')&&visible('S$2.899,40')&&!visible('ISEC')&&!visible('6,346')&&spoken.includes('SNEC'),'Singapore fees');
  assert(document.querySelectorAll('.ls-singapore a[href^="https://www.snec.com.sg/"]').length===3,'SNEC links');
  say('Berapa pendapatannya?');await wait(1600);
  assert(spoken.includes('belum menemukan pendapatan')&&!spoken.includes('rupiah')&&bars().length===5&&!document.querySelector('.ls-singapore')?.textContent?.includes('Rp59,667 miliar'),'SNEC revenue boundary');
  say('Cora berapa pasien LASIK SNEC tahun 2014?');await wait(1600);
  assert(visible('Audit LASIK 2014')&&spoken.includes('645 pasien')&&spoken.includes('1.276 mata'),'SNEC historical audit');
  say('Cora berapa tarif LASIK di Singapura?');await wait(1600);
  assert(visible('S$2.049,20')&&visible('GST 9%')&&spoken.includes('per mata'),'SNEC voice tariff');
  const scope=document.querySelector('.ls-world-heading select') as HTMLSelectElement;
  scope.selectedIndex=[...scope.options].findIndex(option=>option.text==='Jakarta');
  scope.dispatchEvent(new Event('change',{bubbles:true}));
  await wait(1600);
  assert(visible('Kebon Jeruk')&&visible('Ciputra SMG')&&!visible('Undaan'),'city selection');
  const marks=()=>document.querySelectorAll<HTMLElement>('.ls-price-table .ls-price-mark');
  assert(document.querySelectorAll('.ls-price-table thead th').length===3&&!visible('Selisih dari JEC'),'three price columns');
  const labelledRates=()=>Array.from(marks(),mark=>mark.closest('a')?.querySelector('b')?.textContent);
  assert(visible('Rp34,5 jt')&&visible('Rp36 jt')&&labelledRates().join('|')==='Rp32 jt ↗|Rp25 jt ↗|Rp28 jt ↗','Kedoya has 3 cheaper rates, equal and expired prices stay neutral');
  assert(marks()[0].title.includes('2,5 jt lebih murah dari JEC Kedoya (SMILE Pro)')&&marks()[1].title.includes('6,05 jt lebih murah dari JEC Kedoya (7D LASIK)'),'Kedoya references by family');
  click('Surabaya');await wait(1500);
  assert(marks().length===1&&marks()[0].closest('tr')?.textContent?.includes('Ciputra SMG')&&marks()[0].title==='Rp1 jt lebih murah dari JEC Java (SMILE)','Surabaya comparable rates only');
  click('Semarang');await wait(1500);
  assert(marks().length===1&&visible('Arsip 2024')&&marks()[0].title.includes('2,1 jt lebih murah dari JEC Candi'),'Semarang archive within SMILE');
  click('Makassar');await wait(1500);
  assert(!marks().length&&visible('Promo berakhir'),'Makassar promo stays neutral');
  click('Jakarta');await wait(1500);
  say('Kalau Menteng?');
  await wait(1600);
  assert(visible('JEC Menteng dan pesaing') && labelledRates().join('|')==='Rp25 jt ↗|Rp28 jt ↗' && visible('Rp31,05 jt') && spoken.includes('estimasi pihak ketiga'),'Menteng follow-up');
  say('Kalau pendapatannya?');
  await wait(1600);
  assert(visible('Rp85,238') && visible('Rp129,104') && spoken.includes('Menteng') && !visible('Undaan'),'Menteng revenue');
  const originalFetch=window.fetch;
  window.fetch=async(url,init)=>{
    if(String(url).endsWith('/native-connections/stored-datasets'))return Response.json({success:true,data:[
      {dataset_name:'DailyTracking Query',dataset_id:'fake',origin_type:'NATIVE_STORED',storage_status:'READY'}]});
    if(String(url).endsWith('/native-chart-query') && JSON.parse(String(init?.body)).dataset_kind==='STORED')return Response.json({
      success:true,data:{source_kind:'PARQUET',is_sample:false,truncated:false,rows:[
       {dimension:'A · JEC Menteng',series:'annual',value:123456789},{dimension:'B · JEC Kedoya',series:'annual',value:999999}]}
    });
    throw Error('unexpected request');
  };
  click('Muat dari Daily Tracking');await wait(350);
  assert(visible('Rp123.456.789') && !visible('Rp999.999'),'internal snapshot');
  let automatic='';
  window.fetch=async(url,init)=>{
    if(String(url).endsWith('/lasik.json')){
      const sources=['JEC','RS Mata Undaan'].map((provider,i)=>({provider,url:i?'https://rsmataundaan.co.id/':'https://jec.co.id/id',pages:2,status:'checked'}));
      const records=automatic?sources.slice(automatic==='patients'?1:0).flatMap(({provider,url},i)=>[2025,2026].map((y,j)=>({
        provider,url,area:'Surabaya',unit:automatic,end:y+'-09-30',count:100+i*30+j*100,verifiedAt:new Date()
      }))):[];
      return Response.json({schema:1,sources,records,checkedAt:new Date(),nextCheck:new Date(Date.now()+60000)});
    }

    if(String(url).endsWith('/native-connections/stored-datasets'))return Response.json({success:true,data:[
      {dataset_name:'DailyTracking Query',dataset_id:'fake',origin_type:'NATIVE_STORED',storage_status:'READY'}]});
    const spec=JSON.parse(String(init?.body));
    assert(spec.panel.metrics[0].aggregate==='distinct','patient aggregation');
    const counts=(dimension:string,previous:number,current:number)=>[previous,current,9,9,0,0].map((value,i)=>({dimension,series:'m'+i,value}));
    return Response.json({success:true,data:{source_kind:'PARQUET',is_sample:false,truncated:false,rows:[
      ...counts('A · JEC Menteng',80,60),...counts('B · JEC Kedoya',20,40),...counts('C · JEC Java',50,50)]}});
  };
  say('Cora tampilkan sebaran pasien LASIK di Jakarta');
  await wait(1600);
  assert(visible('60,0%')&&visible('+20,0 pp')&&spoken.includes('Kedoya')&&!visible('JEC Java'),'patient split Jakarta');
  say('Bagaimana di Surabaya?');
  await wait(1600);
  assert(visible('JEC Java')&&!visible('Menteng')&&visible('RS Mata Undaan'),'patient split Surabaya');
  click('Isi data pembanding');await wait(100);
  const peerInputs=document.querySelectorAll<HTMLInputElement>('.ls-inputs input');
  for(const [i,value] of ['50','150'].entries()){
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(peerInputs[i],value);
    peerInputs[i].dispatchEvent(new Event('input',{bubbles:true}));
    await wait(50);
  }
  assert(visible('50,0% → 25,0%')&&visible('75,0%')&&visible('+25,0 pp')&&visible('Input manual'),'patient comparison with peer');
  click('Bacakan hasil');await wait(1400);
  assert(spoken.includes('Undaan')&&spoken.includes('masukkan'),'spoken patient share');
  automatic='patients';click('Muat ulang');await wait(1600);
  assert(visible('33,3% → 20,0%')&&visible('Publik')&&!visible('Input manual'),'public patient pair');
  automatic='eyes';click('Muat ulang');await wait(1600);
  assert(visible('Jumlah mata')&&visible('230')&&spoken.includes('mata yang dioperasi')&&!visible('JEC Java'),'automatic matched eye fallback');
  say('Cora jumlah tindakan LASIK per mata jaringan JEC');await wait(1600);
  assert(visible('8.483')&&visible('8.254')&&visible('-2,7%')&&spoken.includes('8254'),'JEC annual operations per eye');
  window.fetch=originalFetch;
  say('Cora pendapatan LASIK di Surabaya');
  await wait(1600);
  assert(visible('Rp17,8 miliar') && spoken.includes('Undaan') && !visible('Rp123.456.789'),'Undaan annual revenue');
  say('Bagaimana tarifnya?');
  await wait(1600);
  assert(visible('Rp33 jt') && !visible('Rp85,238'),'return to tariffs');
  say('Cora matikan mikrofon');
  await wait(1000);
  assert(!current && visible('Aktifkan suara'),'mute');
  assert(!globalCommands,'navigation leak');
  // A later publication must replace both charts and voice answers.
  const values=Object.fromEntries(['assets','liabilities','equity','gross','admin','net','profit','revenue','minority'].map(key=>
    [key,{current:key==='profit'?110:500,previous:100}]));
  const publication={ticker:'JECX',end:'2027-03-31',audit:'test',sha256:'a'.repeat(64),values,
    url:'https://idx.id/Portals/test/JECX/instance.zip'};
  window.fetch=async()=>Response.json({schema:1,checkedAt:new Date(),nextCheck:new Date(Date.now()+60000),
    reports:{JECX:publication},checks:{JECX:'current',SILO:'pending',MIKA:'pending',HEAL:'pending'}});
  root.render(<Fixture key="new-report"/>);
  await wait(500);
  click('Cek status'); await wait(100);
  assert(visible('Menunggu laporan') && visible('3M 2027'),'filing status');
  click('Tutup');await wait(150);
  click('MULAI');await wait(350);
  assert(visible('Kinerja JEC') && visible('3M 2027'),'latest deck');
  click('STOP'); await wait(1500);
  say('Cora bagaimana laba bersih');
  await wait(1500);
  assert(visible('Laba dan beban')&&spoken.includes('naik 10,0 persen'),'dynamic profit');
  say('Cora bandingkan dengan pesaing');
  await wait(1500);
  assert(visible('SILO, MIKA, HEAL')&&!visible('42,2%'),'unmatched periods');
  say('Cora tampilkan pesaing LASIK');
  await wait(1500);
  assert(visible('Pos LASIK belum tersedia')&&!visible('86,2%')&&spoken.includes('belum tersedia'),'no stale LASIK data');
  say('Cora berapa pendapatan LASIK');
  await wait(1500);
  assert(visible('Pos LASIK belum tersedia')&&!visible('Rp85,238')&&visible('FY 2025'),'historical figures are separate');
}
test().then(()=>document.querySelector('#browser-result')!.textContent='PASS briefing voice')
  .catch(e=>document.querySelector('#browser-result')!.textContent=String(e));
