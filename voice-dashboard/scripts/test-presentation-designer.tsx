import {createRoot} from 'react-dom/client';
import {selection,priorQuarter} from '../src/presentation/filters';
import {ThemeProvider} from '../src/theme/ThemeContext';
import {ComponentStyles} from '../src/design-system/ComponentStyles';
import '../src/lobby/lobby.css';
import '../src/enterpriseArchitecture/enterpriseArchitecture.css';
import '../src/enterpriseArchitecture/project-management.css';
import '../src/enterpriseArchitecture/project-workspace.css';
import '../src/theme/shared-universe-atmosphere.css';
import DataStudioWorkspace from '../src/dataStudio/DataStudioWorkspace';
import {ProjectRecordDialog} from '../src/enterpriseArchitecture/ProjectRecordList';
import {MeetingPresentation} from '../src/enterpriseArchitecture/MeetingPresentation';
import type {ProjectRecord} from '../src/enterpriseArchitecture/projectRecords';

let crashed='';
const root=createRoot(document.getElementById('root')!,{onUncaughtError(e){crashed=String(e)+' '+(e as Error).stack?.slice(0,470)}});
const chart={chart_id:crypto.randomUUID(),name:'Pendapatan bulanan',version:1,config:{
  dataset_id:crypto.randomUUID(),dataset_kind:'STORED',chart_type:'column',dimension:'Bulan',measure:'Jumlah',aggregation:'sum'}};
let stored:any,queries=0,denied=false,lastQuery:any;
const id=crypto.randomUUID();
window.fetch=async (path,opts)=>{
  const url=String(path);
  const result=(data:any)=>Response.json({success:true,data});
  if(url.endsWith('/presentations')&&opts?.body){
    stored={...JSON.parse(String(opts.body)),version:1,id};
    return result({id,name:stored.name,version:1});
  }
  if(url.endsWith('/presentations'))return result(stored?[{...stored,count:stored.slides.length,updated:new Date().toISOString()}]:[]);
  if(url.includes('/presentations/'))return result(stored);
  if(url.includes('/columns?kind='))return result({columns:[{name:'TransactionDate',type:'date'},{name:'HealthcareName',type:'varchar'}]});
  if(url.endsWith('/native-charts'))return result([chart]);
  if(url.endsWith('/native-charts/'+chart.chart_id))return denied?new Response('',{status:403}):result(chart);
  if(url.endsWith('/native-chart-query')){
    const spec=JSON.parse(String(opts?.body));
    if(spec.chart_type==='filter_dropdown')return result({rows:[{dimension:'Bandung'},{dimension:'Jakarta'}]});
    lastQuery=spec;
    queries++;
    return result({rows:['Jan','Feb','Mar','Apr','Mei','Jun'].map((dimension,i)=>({dimension,value:[12,17,24,18,36,40][i]})),is_sample:false,truncated:false});
  }
  return Response.json({items:[],success:true});
};
const wait=(ms=160)=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(selector:string){
  for(let i=0;i<1500&&!document.querySelector(selector);i++)await wait(15);
  check(document.querySelector(selector),'Timed out waiting for '+selector);
}
function check(value:unknown,error:string){if(!value)throw Error(error)}
const click=async (label:string,scope='body')=>{
  const b=[...document.querySelectorAll<HTMLButtonElement>(scope+' button')].find(b=>b.textContent?.trim().includes(label)&&!b.disabled);
  check(b,'Tidak ditemukan '+label);b!.click();await wait(350);
};
async function fill(selector:string,value:string){
  const element=document.querySelector(selector)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value')!.set!.call(element,value);
  element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true}));
  await wait(450);
}
async function test(){
  const period={dataset_id:'a',dataset_kind:'STORED' as const,dateField:'TransactionDate',yearOnly:false,branchField:'HealthcareName',year:'2026',branch:'Kedoya',quarter:3};
  check(selection(period).map(f=>f.value).join(',')==='2026-07-01,2026-10-01,Kedoya','Q3 date boundaries');
  check(selection(priorQuarter({...period,quarter:1})).map(f=>f.value).join(',')==='2025-10-01,2026-01-01,Kedoya','Prior Q4 across years');
  const render=(node:React.ReactNode)=>root.render(<ThemeProvider>{node}</ThemeProvider>);
  let created:ProjectRecord|undefined;
  const next = () => click('Berikutnya','.ea-meeting-wizard-footer');
  const go = (name:string) => click(name,'.ea-meeting-wizard .ea-wizard-steps');
  render(<div className="ea-shell ea-workspace ea-pm" data-motion="off"><ProjectRecordDialog kind="meeting" projectName="Evaluasi kinerja cabang" owner="PIC" onCancel={()=>{}} onSave={r=>{created=r}}/></div>);
  await wait(800);
  await go('Tinjau');
  check(!created&&document.querySelector('.ea-meeting-wizard [role=alert]'),'Invalid review allowed');
  await fill('[name=title]','Evaluasi kuartal III');
  await fill('[name=date]','2026-12-19');
  await fill('[name=startTime]','09:00');
  await fill('[name=endTime]','08:00');
  await next();
  check(document.querySelector('.ea-wizard-steps [aria-current]')?.textContent?.includes('Jadwal'),'Invalid time accepted');
  await fill('[name=endTime]','10:00');
  if(location.search==='?meeting')return;
  await next();
  await fill('[placeholder="Nama peserta"]','Peserta uji');
  await fill('[type=email]','uji@example.test');
  await click('Tambah peserta luar','.ea-meeting-invitees');
  await next();
  await next();
  await fill('.ea-minutes-input-row textarea','Tinjau angka cabang');
  await go('Tinjau');
  check(!created&&document.querySelector('.ea-meeting-wizard [role=alert]'),'Draft action lost');
  await click('Tambah','.ea-minutes-row-actions');
  await click('Tinjau meeting','.ea-meeting-wizard-footer');
  check(!created&&document.querySelector('.ea-meeting-review')?.textContent?.includes('uji@example.test'),'Review or invitees missing');
  await click('Sebelumnya','.ea-meeting-wizard-footer');
  await go('Jadwal');
  await fill('[name=title]','Evaluasi cabang');
  await go('Tinjau');
  await click('Simpan meeting','.ea-meeting-wizard-footer');
  check(created?.title==='Evaluasi cabang'&&created?.actionItems?.length===1&&created?.inviteOnCreate,'Incomplete new meeting');
  render(<div className="core-universe-scene"><ComponentStyles name="login-gateway"/>
    <DataStudioWorkspace inUniverse onExit={()=>{}} authorizedRoutes={['studio_charts','studio_designer','studio_forensics','studio_connections','studio_datasets','studio_pipelines','studio_scheduler']}/>
  </div>);
  await wait(1200);
  const nodes=[...document.querySelectorAll('.studio-command-card')].map(n=>n.getBoundingClientRect());
  check(nodes.length===8,'Missing Data Studio cards '+nodes.length);
  check(!nodes.some((n,i)=>nodes.slice(i+1).some(m=>Math.min(m.right,n.right)>Math.max(m.left,n.left)&&Math.min(m.bottom,n.bottom)>Math.max(m.top,n.top))),'Studio cards overlap');
  if(location.search==='?overview')return;
  check(nodes.every(n=>n.top>=0&&n.left>=0&&n.right<=innerWidth&&n.bottom<=innerHeight),'Cards outside viewport '+JSON.stringify(nodes.map(n=>n.bottom)));
  await click('Presentation Designer');await wait(800);
  await click('Presentasi baru');await click('Teks','.pd-center');
  const canvas=document.createElement('canvas');canvas.width=32;canvas.height=20;
  const file=new File([await new Promise<Blob>(resolve=>canvas.toBlob(b=>resolve(b!)))],'pic.png',{type:'image/png'});
  const input=document.querySelector<HTMLInputElement>('.pd-center input[type=file]')!;
  const transfer=new DataTransfer();transfer.items.add(file);input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));await wait(600);
  await waitFor('.pd-layout:not([inert]) .pd-center img');
  await click('Slide baru');await click('Judul','.pd-center');await click('Chart Library','.pd-center');
  await click('Pendapatan bulanan','.pd-picker');await wait(1600);
  await waitFor('.pd-plot .recharts-surface');
  await click('Filter','.pd-center');
  await waitFor('.pd-filters input');
  await fill('.pd-filters input','2026');
  await fill('.pd-filters label:last-of-type select','Bandung');
  await click('Terapkan','.pd-inspector');
  await fill('.pd-inspector select','0');
  await fill('.pd-inspector textarea','Kinerja {{cabang}} · {{tahun}}');
  check(document.querySelector('.pd-center')?.textContent?.includes('Kinerja Bandung · 2026'),'Title substitution');
  check(lastQuery.filters.map((f:any)=>f.value).join(',')==='2026-01-01,2027-01-01,Bandung','Year and branch selection');
  if(location.search==='?edit')return;
  await click('Simpan','.pd-top');
  check(stored.slides.length===2&&stored.slides[0].items[2].kind==='image'&&stored.slides[1].items[1].chartId===chart.chart_id,'Invalid saved slides');
  check(!JSON.stringify(stored.slides).includes(chart.config.dataset_id)&&stored.filters.branch==='Bandung','Invalid filter binding');
  const record:ProjectRecord={id:'meeting-1',kind:'meeting',title:'Evaluasi bulanan',owner:'PIC',status:'Draft',date:'2026-12-19',startTime:'09:00',endTime:'10:00',category:'Meeting rutin',notes:'',presentationText:'Materi awal'};
  let saved:ProjectRecord|undefined;
  render(<div className="ea-shell" data-motion="off"><ProjectRecordDialog record={record} kind="meeting" projectName="Uji" owner="PIC" onCancel={()=>{}} onSave={r=>{saved=r}}/></div>);
  await wait(900);
  await go('Presentasi');
  await click('Pilih atau buat presentasi');await click('Gunakan','.pd-list');
  await go('Tinjau');
  await click('Simpan meeting','.ea-meeting-wizard-footer');await wait(950);
  check(saved?.presentationDeck?.id===id&&saved?.presentationText==='Materi awal','Meeting not saved '+JSON.stringify(saved));
  render(<MeetingPresentation meeting={saved!} projectName="Uji" onClose={()=>{}}/>);await wait(750);
  await click('Berikutnya','.pd-show');await wait(1000);
  await waitFor('.pd-show .recharts-surface');
  await click('Filter','.pd-show');
  await fill('.pd-session label:last-of-type select','Jakarta');
  await click('Terapkan','.pd-show');
  await waitFor('.pd-show .recharts-surface');
  check(lastQuery.filters[2].value==='Jakarta'&&stored.filters.branch==='Bandung','Session should not overwrite defaults');
  for(const key of ['PageUp','PageDown','ArrowLeft','ArrowRight']){
    document.querySelector('.pd-show')!.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
    await wait(400);
    const first=['PageUp','ArrowLeft'].includes(key);
    check(document.querySelector('.pd-show .pd-foot')?.textContent?.includes(first?'1 / 2':'2 / 2'),'Clicker '+key);
  }
  await waitFor('.pd-show .recharts-surface');
  check(document.querySelector('.pd-show')?.textContent?.includes('Kinerja Jakarta · 2026'),'Scope lost');
  if(location.search==='?play')return;
  check(document.querySelector('.pd-show .recharts-surface')&&queries>=2,'No live chart in meeting '+queries+' '+document.querySelector('.pd-show .pd-fit')?.clientHeight);
  await click('Sebelumnya','.pd-show');denied=true;await click('Berikutnya','.pd-show');
  check(document.querySelector('.pd-show')?.textContent?.includes('Grafik tidak tersedia'),'No permission message');
  render(<MeetingPresentation meeting={record} projectName="Uji" onClose={()=>{}}/>);await wait(500);
  check(document.querySelector('.ea-rkat-slideshow'),'Legacy slide regression');
}
test().then(()=>document.getElementById('browser-result')!.textContent='PASS presentation')
.catch(e=>document.getElementById('browser-result')!.textContent=String(e)+' '+crashed+' '+document.body.textContent?.slice(-450));
