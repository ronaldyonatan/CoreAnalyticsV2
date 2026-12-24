// Exercise the actual designer and viewer without a microphone, login or production data.
import {build} from 'vite';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const root=resolve(import.meta.dirname,'..');
const entry=join(root,'scripts','view-test.jsx');
const company=process.env.COMPANY_TEST==='1';
const examples=process.env.CHART_EXAMPLES==='1';
const fixture=examples?await readFile(join(root,'scripts/test-chart-examples.jsx'),'utf8'):company?await readFile(join(root,'scripts/test-company-designer.jsx'),'utf8'):`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ThemeProvider} from '../src/theme/ThemeContext';
import {VoiceControlContext} from '../src/components/VoiceCommandToggle';
import Designer from '../src/dataStudio/DashboardDesigner';
import {defaults} from '../src/dataStudio/executiveModel';
import {emptyConfig} from '../src/dataStudio/visualization/chartTypes';
import {presentationCommand, resolveValues} from '../src/dataStudio/presentationCommands';

localStorage.setItem('coreanalytics-theme','solaris');
const app=createRoot(document.getElementById('root'));
const wait=()=>new Promise(resolve=>setTimeout(resolve,85));
const el=s=>document.querySelector(s);
const all=s=>[...document.querySelectorAll(s)];
const assert=(v,msg)=>{if(!v)throw Error(msg)};
const click=async s=>{const b=typeof s==='string'?el(s):s;assert(b&&!b.disabled,'Not clickable '+s);b.click();await wait()};
const button=label=>all('button').find(b=>b.textContent.includes(label));
const set=async (node,v)=>{
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,v);
  node.dispatchEvent(new Event(node.tagName==='INPUT'?'input':'change',{bubbles:true}));await wait();
};
const say=async text=>{window.dispatchEvent(new CustomEvent('coa-voice-command',{detail:text}));await wait()};
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const page=id(90);
const charts={};
const titles=['Quarterly Revenue','Revenue Summary','Material Summary','Doctor Fee','Fasilitas','Bulan'];
const rows=['JEC Kedoya','JEC Menteng','JEC Cibubur'];
const calls=[];
const cards=titles.map((title,i)=>{
  const chart_id=id(i+10);
  const config={...emptyConfig(),dataset_id:id(88),dimension:i===4?'Facility':i===5?'Date':'Category',chart_type:i===4?'filter_dropdown':i===5?'filter_date':'column'};
  charts[chart_id]={chart:{chart_id,name:title,version:1,config},columns:['Category','Facility','Date'].map(name=>({name,type:name==='Date'?'date':'text'}))};
  return {title,id:id(i+1),chart_id,page_id:page,x:(i%2)*6,y:Math.floor(i/2)*5,w:6,h:5,background:'#112233',drill_path:[],
    mappings:i>=4?[1,2,3,4].map(v=>({target_card_id:id(v),target_column:config.dimension})):[],...(i===5?{control:'month'}:{})};
});
const doc={version:2,pages:[{id:page,name:'Summary'}],cards,frames:[],blocks:[],style:{background:'theme',textColor:'#dddddd'}};
let saved;
window.fetch=async (url,options)=>{
  const spec=JSON.parse(options?.body||'{}');
  if(!spec.chart_type)return Response.json({data:[]});
  calls.push(spec);
  const values=spec.chart_type==='filter_dropdown'?rows:['Jan','Feb','Mar'];
  const amounts=spec.filters?.some(f=>f.column==='Facility'&&f.value===rows[1])?[12,18,14]:[15,11,19];
  return Response.json({data:{rows:values.map((dimension,i)=>({dimension,series:null,value:amounts[i]})),truncated:false,is_sample:false,columns:[]}});
};
const render=async (edit,enabled=true)=>{
  app.render(<ThemeProvider><VoiceControlContext.Provider value={{isEnabled:enabled,isListening:enabled,toggleListening:()=>{},coraWake:'idle'}}>
    <Designer key={String(edit)} initial={{name:'Company Performance · Uji',document:edit?doc:saved,charts}}
      readOnly={!edit} startInEditor={edit} nativeDraft onSave={edit?async(name,value)=>{saved=JSON.parse(JSON.stringify(value))}:undefined}/>
  </VoiceControlContext.Provider></ThemeProvider>);await wait();
};
async function run(){
  const original=charts[id(10)].chart.config;
  charts[id(10)].chart.config={...original,chart_type:'table',series:'Indicator',measure:'Score',aggregation:'max',properties:{...original.properties,intelligence:defaults()}};
  await render(true);
  await click('[aria-label="Atur Quarterly Revenue"]');
  assert(all('.dd-surface label').length===1 && all('.ek-form input[type=checkbox]').length>=3,'Missing KPI options');
  for(const input of all('.ek-form input[type=checkbox]')){
    if(input.offsetWidth)assert(input.offsetWidth===16 && getComputedStyle(input.parentElement).display==='flex','KPI label alignment');
  }
  assert(!el('.dd-surface select'),'Unexpected add shortcut in KPI properties');
  await click('.dd-surface label');
  await click('.dd-settings-title button');
  await click(button('Simpan dashboard'));
  assert(saved.cards[0].composition.transparent===true,'KPI option not saved');
  app.render(null);await wait();
  charts[id(10)].chart.config=original;
  await render(true);
  const transfer=new DataTransfer();
  const drag=(node,type,x,y)=>node.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:x,clientY:y}));
  const target=el('.dd-card-head');
  const rect=target.getBoundingClientRect();
  drag(button('2 kolom'),'dragstart',0,0);
  drag(target,'dragover',rect.left+20,rect.top+5);
  drag(target,'drop',rect.left+20,rect.top+5);
  drag(button('2 kolom'),'dragend',0,0);
  await wait();
  assert(all('.dd-frame').length===2,'Layout drop failed');
  await click('.dd-preset');
  assert(all('.dd-frame').length===3,'Layout click failed');
  await wait();
  const slotBounds=()=>all('.dd-frame').at(-1).getBoundingClientRect();
  // Wait for the scaled canvas to finish resizing and reveal the appended slot.
  for(let n=0;n<12 && slotBounds().top>=innerHeight;n++)await wait();
  const appended=slotBounds();
  assert(appended.height>0&&appended.top<innerHeight&&appended.bottom>0,'New slot out of view '+appended.top+' / '+innerHeight);
  await click(button('Simpan dashboard'));
  assert(saved?.frames.length===3,'Missing saved slots');
  assert(saved.frames[0].w===6&&saved.frames[1].x===6&&saved.frames[2].w===12,'Incorrect saved layout');
  assert(saved.frames[0].y===0&&saved.frames[2].y===20,'Wrong drop row or appended slot');
  for(let i=0;i<3;i++)await click('.dd-frame-head button');
  await click('[aria-label="Atur Quarterly Revenue"]');
  assert(el('.dd-surface') && !el('.dd-surface select'),'Unexpected add shortcut in chart properties');
  for(const label of all('.dd-surface label')){
    await click(label);
    assert(label.querySelector('input').checked,'Checkbox label not clickable');
    assert(getComputedStyle(label).display==='flex' && label.querySelector('input').offsetWidth===16,'Misaligned checkbox');
  }
  await click('.dd-settings-title button');
  for(const name of ['Konten','Chart Library','Layout']){
    const tab=all('.dd-palette-tabs button').find(b=>b.textContent===name);
    await click(tab);
    assert(tab.getAttribute('aria-selected')==='true','Sidebar tab unavailable '+name);
  }
  await click(button('▦ Komponen'));
  assert(all('.dd-map-list > details').length===6,'Expected 6 components including filters');
  assert(el('.dd-map-list').textContent.includes('Quarterly Revenue · V1'),'Chart reference missing');
  await click('.dd-map header button');
  await click(button('Dashboard Properties'));
  await click(button('General'));
  assert(all('.dd-motif-list button').length===5,'Missing dashboard backgrounds');
  for(const b of all('.dd-motif-list button')){
    await click(b);
    assert(b.getAttribute('aria-pressed')==='true','Missing motif selection');
    if(b.textContent==='Polos')assert(!el('.dd-canvas .dd-scenery')&&!el('.dd-motifs input'),'Plain has motion');
    else assert(el('.dd-canvas > .dd-scenery') && el('.dd-motifs input'),'Missing global motif');
  }
  await click('.dd-motifs label');
  await click(button('Voice & Presentation'));
  assert(all('.ddp-row:not(.ddp-head)').length===4,'Filter numbered as plot');
  await click(el('.ddp-switches input'));
  await set(el('.ddp-row input[placeholder]'),'Pendapatan');
  await set(el('.ddp-settings-compare select'),id(5));
  await say('Tampilkan grafik 1');
  assert(!el('.ddp-stage'),'Voice active while editing');
  if(location.search==='?settings')return;
  await click(el('.dd-clear-selection'));
  await click(button('Simpan dashboard'));
  assert(saved.cards[0].surface?.transparent && !saved.cards[0].surface.sky,'Missing chart surface');
  assert(saved.cards.slice(1).every(c=>!c.surface),'Other charts changed');
  assert(saved?.presentation[0].charts[0].alias==='Pendapatan','Missing saved alias');
  assert(saved.presentation[0].compare_id===id(5),'Missing saved comparison');
  const snapshot=JSON.stringify(saved);
  await render(false);
  assert(el('.dd-card[data-transparent]') && !el('.dd-card[data-sky]'),'Incorrect component surface');
  const layer=el('.dd-canvas[data-backdrop=grid] > .dd-scenery[data-motion]');
  assert(layer && getComputedStyle(layer,'::before').backgroundImage.includes('linear-gradient'),'Missing global grid');
  const before=getComputedStyle(layer,'::before').backgroundImage;
  layer.parentElement.style.setProperty('--core-primary','#ff0011');
  assert(before!==getComputedStyle(layer,'::before').backgroundImage,'Theme accent ignored');
  assert(!button('▦ Komponen'),'Viewer without edit access saw source panel');
  await say('Tampilkan pendapatan');
  assert(all('.ddp-grid article').length===1,'Alias not focused');
  await say('Tampilkan grafik satu dua tiga');
  assert(all('.ddp-grid article').length===3,'Three-panel selection failed');
  await say('Tampilkan grafik 1 dan 40');
  assert(el('.ddp-warning') && all('.ddp-grid article').length===3,'Invalid number applied');
  calls.length=0;
  await say('Bandingkan grafik 1 dan 2 untuk Kedoya dan Menteng');
  assert(all('.ddp-side').length===2 && all('.ddp-grid article').length===4,'Compare not applied');
  const queries=calls.filter(q=>q.chart_type==='column');
  for(const v of rows.slice(0,2))assert(queries.filter(q=>q.filters.some(f=>f.column==='Facility'&&f.value===v)).length===2,'Bad filter '+v);
  if(location.search==='?compare')return;
  await say('Ganti sebelah kanan menjadi Cibubur');
  assert(el('.ddp-side:last-child h3').textContent.includes('Cibubur'),'Failed change right');
  calls.length=0;
  await say('Ubah periode menjadi November 2026');
  assert(calls.filter(q=>q.filters.some(f=>f.column==='Date'&&f.value==='2026-11-01')).length===4,'Dates not synchronized');
  await say('Keluar dari perbandingan');
  assert(all('.ddp-grid article').length===2,'Lost selection on exit');
  await say('Kembali ke tampilan sebelumnya');
  assert(all('.ddp-side').length===2,'Previous view failed');
  await say('Tampilkan semua grafik');
  assert(!el('.ddp-stage') && el('.dd-canvas'),'Missing original');
  await say('Cora tampilkan grafik 1, 2, 3, 4');
  assert(all('.ddp-grid article').length===4 && el('.ddp-grid').style.getPropertyValue('--ddp-cols')==='2','Four-chart layout failed');
  await say('Bandingkan grafik 2 dan 3 untuk Kedoya dan cabang lain');
  assert(el('.ddp-compare') && !el('.ddp-side h3'),'Unclear values applied');
  await set(all('.ddp-compare select')[0],rows[0]);
  await set(all('.ddp-compare select')[1],rows[1]);
  await click(button('Terapkan perbandingan'));
  assert(all('.ddp-grid article>header>b').map(n=>n.textContent).join(',')==='02,03,02,03','Manual fallback lost voice selection');
  await say('Tampilan awal');
  await render(false,false);
  await say('Tampilkan grafik dua');
  assert(!el('.ddp-stage'),'Voice not disabled');
  await click(button('Pilih grafik'));
  await click(el('.ddp-picks button'));
  await click(button('Tampilkan 1 grafik'));
  await click(button('Bandingkan'));
  await set(all('.ddp-compare select')[0],rows[0]);
  await set(all('.ddp-compare select')[1],rows[1]);
  await click(button('Terapkan perbandingan'));
  assert(all('.ddp-side').length===2,'Manual comparison failed');
  assert(JSON.stringify(saved)===snapshot,'Saved configuration mutated');
  assert(resolveValues('Menteng',['JEC Menteng','RS Menteng']).length===0,'Ambiguous alias');
  assert(!presentationCommand('buka data studio',[]),'Global navigation intercepted');
  await click(button('Tampilan awal'));
  await render(true);
  saved=JSON.parse(snapshot);
  saved.presentation[0].direction='rows';
  saved.presentation[0].compare_id=id(6);
  await render(false);
  calls.length=0;
  await say('Bandingkan grafik 1 untuk Januari 2026 dan Februari 2026');
  assert(el('.ddp-stage[data-mode=rows]') && all('.ddp-grid article').length===2,'Period comparison missing');
  for(const date of ['2026-01-01','2026-02-01'])
    assert(calls.some(q=>q.filters.some(f=>f.column==='Date'&&f.operator==='gte'&&f.value===date)),'Missing period '+date);
  await say('Ganti sebelah bawah menjadi Oktober 2026');
  assert(el('.ddp-side:last-child h3').textContent.includes('2026-10'),'Failed change bottom');
}
run().then(()=>document.querySelector('output').textContent='PASS').catch(e=>document.querySelector('output').textContent=String(e));
`;
const [bundle]=await build({root,configFile:false,logLevel:'error',define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'view-test',enforce:'pre',resolveId(id){if(id===entry)return id;},load(id){if(id===entry)return fixture;}}],
  build:{write:false,lib:{entry,name:'DashboardTest',formats:['iife']}}});
const dir=await mkdtemp(join(tmpdir(),'core-dashboard-present-'));
try {
  const assets=join(root,'dist/assets');
  const styles=(await readdir(assets)).filter(f=>/^(App|index|EaFolderHeader|LobbyDashboardCatalog)-.*\.css$/.test(f)).sort().reverse();
  if(styles.length<2)throw Error('Build the dashboard first');
  await writeFile(join(dir,'style.css'),(await Promise.all(styles.map(f=>readFile(join(assets,f),'utf8')))).join('\n'));
  await writeFile(join(dir,'test.js'),bundle.output.find(f=>f.type==='chunk').code);
  await writeFile(join(dir,'test.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><output hidden>pending</output><div id="root"></div><script src="test.js"></script>');
  const mode=process.env.DASH_SHOT;
  const args=['--headless','--no-first-run','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND','--disable-gpu','--no-default-browser-check','--user-data-dir='+dir,'--virtual-time-budget=15000','--window-size='+(process.env.DASH_SIZE||'1370,810'),'--dump-dom'];
  if(mode)args.push('--screenshot='+join(tmpdir(),'dashboard-'+mode+'.png'));
  const {stdout}=await promisify(execFile)(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    [...args,pathToFileURL(join(dir,'test.html')).href+(mode?'?'+mode:'')],{timeout:55000,maxBuffer:4*1024*1024});
  const match=stdout.match(/<output hidden[^>]*>([^<]*)<\/output>/);
  if(match?.[1]!=='PASS')throw Error(match?.[1]||'No result');
  console.log(examples?'PASS Chart Library examples':company?'PASS Company designer parity':'PASS Dashboard Designer presentation',mode?join(tmpdir(),'dashboard-'+mode+'.png'):'flow');
}finally{await rm(dir,{recursive:true,force:true,maxRetries:3});}
