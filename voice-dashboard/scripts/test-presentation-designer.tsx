import DataNotifications from '../src/components/DataNotifications';
import {lineageFixture,testLineage,testLineageWarnings} from './test-lineage-browser';
import {connectionFixture,testConnections} from "./test-connections";
import {analyzeFixture,testAnalyze} from './test-analyze';
import {ImpactDialog} from '../src/dataStudio/LineageImpact';
import NativeSQLQueryDetails from '../src/dataStudio/NativeSQLQueryDetails';
import ArchiveConfirmation from '../src/dataStudio/ArchiveConfirmation';
import Lobby from '../src/lobby/Lobby';
import {emptyWorkspace,newActivity} from '../src/enterpriseArchitecture/model';
import {newProjectTask} from '../src/enterpriseArchitecture/projectTimeline';
import {healthFixture,testHealth} from './test-data-health';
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
const projects=['Renovasi klinik','Layanan digital'].map(name=>({...newActivity(2026,'Unit'),name}));
const initial={...emptyWorkspace(),activities:[projects[0]],independentProjects:[projects[1]],projectTasks:Object.fromEntries(projects.map((p,i)=>[p.id,
  ['Review anggaran','Evaluasi bulanan','Konfirmasi pelaksanaan','Persiapan meeting'].map((name,k)=>({
    ...newProjectTask(p),name,pic:i?'Rani':'Dina',status:['todo','doing','blocked','done'][k],priority:'normal',progress:[0,60,40,100][k],endDate:'2026-12-22'
  }))]))};
let workspace=initial,reads=0,writes=0;
let stored:any,queries=0,denied=false,lastQuery:any;
let verifiedChat=false,testOk=false,daily=true,testAttempts=0;
const id=crypto.randomUUID();
const alerts=['duplicate','pending','stale'].map((kind,i)=>({kind,key:String(i),demo:i<2,datasetId:i===1?'b':'a',read:false,name:i===1?'Branch summary':'Daily Tracking',time:new Date().toISOString(),category:i===1?'forensics':'health'}));
let showDemo=true;
let resolvedAt='';
window.fetch=async (path,opts)=>{
  const url=String(path);
  if(url.endsWith('/studio/notifications')){
    const body=JSON.parse(String(opts?.body??'{}'));
    if(body.action==='read')for(const i of alerts)if(body.keys.includes(i.key))i.read=true;
    if(body.action==='resolve_demo')resolvedAt=new Date().toISOString();
    if(body.action==='reset_demo'){resolvedAt='';for(const i of alerts)if(i.demo)i.read=false}
    if(body.action==='dismiss_demo')showDemo=false;
    if(body.action==='test')testOk=verifiedChat&&Object.keys(body).length===1&&++testAttempts>1;
    if(body.action==='topics')daily=body.daily;
    const card={state:'review',unavailable:false,count:1,rows:[
      {topic:'health',count:1,total:2,complete:2,state:'review'},{topic:'forensics',count:0,total:1,complete:1,state:'ok'}]};
    const resolved=showDemo&&resolvedAt?alerts.filter(i=>i.demo).map(i=>({...i,resolvedAt})):[];
    return Response.json({success:true,data:{admin:true,items:alerts.filter(i=>(showDemo&&!resolvedAt)||!i.demo),resolved,asOf:Date.now(),card,telegram:{bot:'ExampleBot',verified:verifiedChat,
      suffix:'1234',daily,health:true,forensics:true,dailyNext:daily?'2026-12-22T00:00:00Z':null,
      testAt:testAttempts?new Date().toISOString():null,testError:testOk?null:'DNS',testOk}}});
  }
  if(url.endsWith('/enterprise-architecture/workspace')){
    if(opts?.method==='PUT'){
      workspace=JSON.parse(String(opts.body)).state;writes++;
      return Response.json({revision:writes+1});
    }
    reads++;return Response.json({state:workspace,revision:writes+1,canEdit:true});
  }
  const lineage=lineageFixture(url);if(lineage)return lineage;
  const connection=connectionFixture(url,opts);
  if(connection)return connection;
  const analysis=analyzeFixture(url,opts);
  if(analysis)return analysis;
  const health=healthFixture(url,opts);
  if(health)return health;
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
    <DataNotifications settings/><DataStudioWorkspace inUniverse onExit={()=>{}} authorizedRoutes={['studio_charts','studio_designer','studio_forensics','studio_connections','studio_datasets','studio_pipelines','studio_scheduler']}/>
  </div>);
  await wait(1200);
  const nodes=[...document.querySelectorAll('.studio-command-card')].map(n=>n.getBoundingClientRect());
  check(nodes.length===7,'Missing Data Studio cards '+nodes.length);
  check(!nodes.some((n,i)=>nodes.slice(i+1).some(m=>Math.min(m.right,n.right)>Math.max(m.left,n.left)&&Math.min(m.bottom,n.bottom)>Math.max(m.top,n.top))),'Studio cards overlap');
  if(location.search==='?overview')return;
  if(!location.search||['?alerts','?telegram','?notifications'].includes(location.search)){
    const hit=async(selector:string)=>{
      const el=document.querySelector<HTMLButtonElement>(selector);
      check(el,'missing notification control '+selector);el!.click();await wait(300);
    };
    const badge=()=>document.querySelector('.ca-alert-bell .ca-alert-badge');
    check(badge()?.textContent==='3'&&getComputedStyle(badge()!).backgroundColor==='rgb(223, 24, 59)','red unread badge');
    await hit('.ca-alert-bell');
    check(document.querySelectorAll('.ca-alert-modal[open] article').length===3,'active findings');
    check(document.querySelectorAll('.ca-demo-tag').length===2,'examples must be labelled');
    check(!document.querySelector('.ca-alert-modal[open] nav:not(.ca-alert-tabs),.ca-alert-modal[open] input'),'settings leaked into bell');
    check(document.querySelectorAll('.ca-alert-tabs button').length===3,'history tabs');
    check(document.querySelectorAll('.ca-alert-modal .ca-card-line').length===2,'missing mini dashboard');
    check(document.querySelector('.ca-alert-card[data-state=review]'),'incorrect alert state');
    if(location.search==='?alerts')return;
    await hit('.ca-alert-tabs [data-view=resolved]');
    check(!document.querySelector('.ca-alert-modal article')&&document.querySelector('.ca-alert-retention')?.textContent?.includes('30'),'empty 30-day history');
    await hit('.ca-alert-tabs [data-view=active]');
    check(badge()?.textContent==='3','opening inbox marked alerts read');
    const subject=document.querySelector<HTMLElement>('.ca-alert-modal article h3')!;
    subject.scrollIntoView({block:'center'});
    const bounds=subject.getBoundingClientRect();
    const target=document.elementFromPoint(bounds.x+8,bounds.y+bounds.height/2) as HTMLElement;
    check(target?.matches('.ca-alert-open'),'notification title should open detail');
    target.click();await wait(300);
    await waitFor('dialog.dhc[open] #dhc-title');
    check(document.querySelector('#dhc-title')?.textContent==='Daily Tracking'&&!document.querySelector('.ca-alert-modal[open]'),'health deep link');
    check(badge()?.textContent==='2','single read');
    await hit('.dhc-sync button:last-child');
    await hit('.studio-window-close');
    await hit('.ca-alert-bell');
    check(badge()?.textContent==='2'&&document.querySelector('.ca-alert-seen'),'read state after reopening');
    await hit('.ca-alert-modal article[data-read=false] .ca-alert-read');
    check(badge()?.textContent==='1'&&document.querySelector('.ca-alert-modal[open]'),'mark read without navigation');
    await hit('.ca-alert-modal article:nth-of-type(2) .ca-alert-open');
    await waitFor('.forensics-detail');
    check(document.querySelector('.forensics-detail h2')?.textContent==='Branch summary','forensics deep link for read item');
    await hit('.studio-window-close');
    await hit('.ca-alert-bell');
    await hit('.ca-alert-count button');
    check(!badge()&&!document.querySelector('.ca-alert-dot'),'mark all read should hide badge');
    check(document.querySelectorAll('.ca-alert-modal article[data-read=true]').length===3,'read alerts stay active');
    await hit('.ca-demo-tools button:first-of-type');
    check(document.querySelectorAll('article[data-resolved=true] time').length===4&&!badge(),'two timestamps per resolved item');
    check(!document.querySelector('.ca-alert-read,.ca-alert-count'),'history should not be unread');
    await hit('.ca-alert-tabs [data-view=all]');
    check(document.querySelectorAll('.ca-alert-modal article').length===3,'all combines both statuses');
    await hit('.ca-alert-modal article[data-resolved=true] .ca-alert-open');
    await waitFor('dialog.dhc[open] #dhc-title');
    await hit('.dhc-sync button:last-child');
    await hit('.studio-window-close');
    await hit('.ca-alert-bell');
    check(document.querySelectorAll('.ca-alert-modal article').length===1,'only active on reopen');
    await hit('.ca-alert-tabs [data-view=resolved]');
    await hit('.ca-demo-tools button:first-of-type');
    check(badge()?.textContent==='2'&&alerts[2].read,'replay only examples');
    await hit('.ca-demo-tools button:last-of-type');
    check(!badge()&&!document.querySelector('.ca-demo-tag')&&document.querySelectorAll('.ca-alert-modal article').length===1,'remove only examples');
    showDemo=true;
    await hit('.ca-alert-head button:last-child');
    await hit('.ca-alert-config');
    check(document.querySelector('.ca-alert-modal input[name=chat]'),'personal Telegram');
    check(!document.querySelector('.ca-alert-test'),'unverified test button');
    verifiedChat=true;
    await hit('.ca-alert-head button:first-of-type');
    await hit('.ca-alert-test');
    check(document.querySelector('.ca-alert-modal [role=alert]')?.textContent?.includes('DNS'),'Telegram delivery failure diagnostic');
    await hit('.ca-alert-test');
    check(testOk&&document.querySelector('.ca-alert-modal [role=status]'),'manual Telegram test');
    check(document.querySelector('.ca-alert-schedule')?.textContent?.includes('07.00 WIB'),'daily report time');
    if(location.search==='?telegram')return;
    await hit('.ca-alert-modal input[name=daily]');
    await hit('.ca-alert-actions button:first-child');
    check(daily===false,'disable daily report');
    await hit('.ca-alert-modal nav button:last-child');
    check(document.querySelector('.ca-alert-modal input[type=password]'),'bot secret');
    await hit('.ca-alert-head button:last-child');
    if(location.search==='?notifications')return;
  }
  if(!location.search||location.search.startsWith('?lineage')){await testLineage();if(location.search)return;}
  if(!location.search||['?connections','?transfer'].includes(location.search)){await testConnections();if(location.search)return;}
  check(nodes.every(n=>n.top>=0&&n.left>=0&&n.right<=innerWidth&&n.bottom<=innerHeight),'Cards outside viewport '+JSON.stringify(nodes.map(n=>n.bottom)));
  check(!document.querySelector('.dhc-launch,.studio-command-card--presentations'),'Data Studio navigation');
  if(!location.search||['?sheet','?pivot','?comparison','?analysis-chart','?analyze-full'].includes(location.search)){
    await testAnalyze();
    if(location.search)return;
  }
  await testHealth();
  if(['?duplicates','?healthall','?health','?catalog'].includes(location.search))return;
  if(!location.search)await testLineageWarnings(
    ()=>render(<NativeSQLQueryDetails datasetId="a" datasetName="Daily Tracking" pending={false} onDirtyChange={()=>{}}/>),
    ()=>render(<ArchiveConfirmation kind="dataset" objectId="a" name="Daily Tracking" onConfirm={()=>{throw Error('Unexpected archive')}} onCancel={()=>{}}/>),
    ()=>render(<ImpactDialog key="pipeline" root={{kind:'pipeline',id:'pipe',name:'Monthly sales'}} onClose={()=>{}} onSave={()=>{}}/>),
    ()=>render(<ImpactDialog key="chart" root={{kind:'chart',id:'Amount',name:'Pendapatan bulanan'}} onClose={()=>{}} onDelete={()=>{}}/>));
  if(!location.search){
    const routes=['studio_datasets','studio_forensics'];
    const noop=()=>{};
    for(const index of [0,1]){
      alerts[index].read=false;
      render(<Lobby name="Dina" user={null} canStudio authorizedRoutes={routes} activeRoute="" onDashboards={noop}
        onLogout={noop} onPasswordChanged={noop} onStudio={initialAlert=>render(<DataStudioWorkspace inUniverse
          initialAlert={initialAlert} authorizedRoutes={routes}/>)}/>);
      await wait(550);
      document.querySelector<HTMLButtonElement>('.lobby-command-tools .ca-alert-bell')!.click();
      await wait(350);
      document.querySelectorAll<HTMLButtonElement>('.ca-alert-modal .ca-alert-open')[index].click();
      const selector=index?'.forensics-detail h2':'dialog.dhc[open] #dhc-title';
      await waitFor(selector);
      check(document.querySelector(selector)?.textContent===alerts[index].name&&alerts[index].read,'lobby notification destination');
    }
  }
  const lobby=async(routes:string[])=>{
    const noop=()=>{};
    render(<div className="core-universe-scene"><ComponentStyles name="login-gateway"/>
      <Lobby key={routes.join()} name="Dina" user={null} canStudio authorizedRoutes={routes} activeRoute="" onStudio={noop} onDashboards={noop} onLogout={noop} onPasswordChanged={noop} onGroups={noop} onUsers={noop}/>
    </div>);
    await wait(800);
    await click('Workspace','.lobby-command-stage');
    await wait(500);
  };
  await lobby(['studio_designer']);
  check(!reads && document.querySelector('.pd-root')&&!document.querySelector('.th-tasks'),'Designer permissions');
  await lobby(['ea_project_management']);
  check(!document.querySelector('.pd-root')&&document.querySelectorAll('.task-hub > nav button').length===1,'Tasks permissions');
  await lobby(['ea_project_management','studio_designer']);
  check(document.querySelectorAll('.th-board article').length===8,'Workspace tasks missing');
  if(location.search==='?workspace')return;
  await fill('.th-tools select:last-of-type','pic');
  check(document.querySelectorAll('.th-board section').length===2,'group by PIC');
  await click('List','.th-tools');
  await click('My tasks','.th-scopes');
  check(document.querySelectorAll('.th-list article').length===4,'PIC filter');
  await click('Review anggaran','.th-list');
  await wait(500);
  check(document.querySelector('dialog.ea-pm-drawer[open]'),'task dialog');
  if(location.search==='?task')return;
  document.querySelector<HTMLButtonElement>('dialog.ea-pm-drawer header button')!.click();await wait(650);
  await fill('.th-list article select','done');
  check(writes===1&&workspace.projectTasks[projects[0].id].some(t=>t.status==='done'&&t.activityLog?.length)&&workspace.projectTasks[projects[1].id][0].status==='todo','status persistence');
  await click('New task','.th-tasks');
  await fill('.th-tasks > .th-actions select',projects[1].id);
  await fill('.ea-task-title input','Test task');
  await click('Simpan task','.ea-pm-task-form');
  await wait(550);
  check(writes===2&&workspace.projectTasks[projects[1].id].some(t=>t.name==='Test task'),'new task persisted on the right project');
  await click('Presentation Designer','.task-hub > nav');await wait(800);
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
