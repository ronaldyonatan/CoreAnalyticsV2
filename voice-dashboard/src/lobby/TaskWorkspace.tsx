import { coreConfirm } from '../components/coreDialog';
import {useEffect, useState} from 'react';
import {CalendarDays, CheckCheck, Columns3, Flag, List, ListChecks, Plus, Presentation, RefreshCw, Search, UserRound} from 'lucide-react';
import PresentationDesigner from '../presentation/PresentationDesigner';
import {useEnterpriseWorkspace} from '../enterpriseArchitecture/workspaceRepository';
import {ProjectTaskDrawer} from '../enterpriseArchitecture/ProjectTaskDrawer';
import {emptyProjectWorkspace, type ProjectWorkspaceData} from '../enterpriseArchitecture/projectRecords';
import type {Activity} from '../enterpriseArchitecture/model';
import {newProjectTask, progressForStatus, projectDivision, recordTaskChanges, removeProjectTask, taskActivity,
  taskPriorities, taskStatuses, type ProjectTask, type TaskActor} from '../enterpriseArchitecture/projectTimeline';
import './task-workspace.css';

type Props={actor:TaskActor;en:boolean;canTasks:boolean;canDesign:boolean;dirty:(v:boolean)=>void;busy:(v:boolean)=>void};
type Entry={project:Activity;task:ProjectTask};
type Status=ProjectTask['status'];
const statuses=Object.keys(taskStatuses) as Status[];
const priorityOrder=Object.keys(taskPriorities).slice(1).concat('none');
const unique=(values:string[])=>[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b));
const normalize=(name:string)=>name.trim().toLowerCase();
const todayWIB=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jakarta'}).format(new Date());

export default function TaskWorkspace({canTasks,canDesign,actor,en,dirty,busy}:Props){
  const [slides,setSlides]=useState(!canTasks);
  const [changed,setChanged]=useState(false);
  const [saving,setSaving]=useState(false);
  useEffect(()=>{dirty(changed);busy(saving)},[changed,saving,dirty,busy]);
  async function switchTo(next:boolean){
    if(next===slides||saving)return;
    if(changed&&!await coreConfirm(en?'Discard unsaved changes?':'Buang perubahan yang belum tersimpan?'))return;
    setChanged(false);
    setSlides(next);
  }
  return <section className="task-hub">
    <nav aria-label="Workspace">
      {canTasks&&<button aria-pressed={!slides} disabled={saving} onClick={()=>switchTo(false)}><ListChecks size={17}/>{en?'Tasks':'Tugas'}</button>}
      {canDesign&&<button aria-pressed={slides} disabled={saving} onClick={()=>switchTo(true)}><Presentation size={17}/>Presentation Designer</button>}
    </nav>
    {slides&&canDesign?<PresentationDesigner dirty={setChanged}/>:canTasks&&
      <Tasks actor={actor} en={en} dirty={setChanged} busy={setSaving}/>}
  </section>;
}

function Tasks({actor,en,dirty,busy}:Pick<Props,'actor'|'en'|'dirty'|'busy'>){
  const t=(id:string,english:string)=>en?english:id;
  const {data,setData,status,canEdit,pending,reloadData,retrySave}=useEnterpriseWorkspace();
  const [scope,setScope]=useState('all');
  const [group,setGroup]=useState('status');
  const [board,setBoard]=useState(true);
  const [query,setQuery]=useState('');
  const [projectId,setProjectId]=useState('');
  const [adding,setAdding]=useState(false);
  const [drawer,setDrawer]=useState<Entry>();
  const [today,setToday]=useState(todayWIB);
  useEffect(()=>{const id=setInterval(()=>setToday(todayWIB()),60000);return ()=>clearInterval(id)},[]);
  const failed=status==='failed'||status==='conflict';
  const saving=pending&&!failed;
  useEffect(()=>{dirty(pending);busy(saving)},[pending,saving,dirty,busy]);
  const names=en?{todo:'To do',doing:'In progress',blocked:'Blocked',done:'Done'}:taskStatuses;
  const priorities:Record<string,string>=en?{urgent:'Urgent',high:'High',normal:'Normal',low:'Low',none:'No priority'}:taskPriorities;
  const unassigned=t('Belum ada PIC','Unassigned');
  const projects=[...data.activities,...data.independentProjects??[]];
  const entries=projects.flatMap(project=>(data.projectTasks?.[project.id]??[]).map(task=>({project,task})));
  const overdue=(task:ProjectTask)=>task.status!=='done'&&!!task.endDate&&task.endDate<today;
  const mine=(task:ProjectTask)=>task.picUserId?task.picUserId===actor.id:!!task.pic&&normalize(task.pic)===normalize(actor.name);
  const needle=normalize(query);
  const matching=entries.filter(({task,project})=>(!projectId||projectId===project.id)&&
    [project.name,task.name,task.pic,task.division].some(s=>s&&normalize(s).includes(needle)));
  const views=[
    {id:'all',title:t('Semua tugas','All tasks'),include:()=>true},
    {id:'mine',title:t('Tugas saya','My tasks'),include:mine},
    {id:'late',title:t('Terlambat','Overdue'),include:overdue},
    {id:'today',title:t('Jatuh tempo hari ini','Due today'),include:(task:ProjectTask)=>task.endDate===today&&task.status!=='done'},
  ];
  const visible=matching.filter(({task})=>views.find(v=>v.id===scope)!.include(task))
    .sort((a,b)=>(a.task.endDate||'9999').localeCompare(b.task.endDate||'9999')||a.task.name.localeCompare(b.task.name));
  const key=(task:ProjectTask)=>group==='pic'?task.pic.trim()||unassigned:group==='priority'?task.priority||'none':task.status;
  const groups=new Map<string,Entry[]>();
  if(group==='status')statuses.forEach(k=>groups.set(k,[]));
  for(const entry of visible){
    const k=key(entry.task);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k)!.push(entry);
  }
  const keys=group==='priority'?priorityOrder.filter(k=>groups.has(k)):group==='pic'?unique([...groups.keys()]):[...groups.keys()];
  const dateFormat=new Intl.DateTimeFormat(en?'en-GB':'id-ID',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  function updateTasks(project:Activity,change:(prev:ProjectTask[])=>ProjectTask[]){
    if(!canEdit)return;
    setData(old=>({...old,projectTasks:{...old.projectTasks,[project.id]:change(old.projectTasks?.[project.id]??[])}}));
  }
  function updateProject(project:Activity,change:(prev:ProjectWorkspaceData)=>ProjectWorkspaceData){
    if(!canEdit)return;
    setData(old=>({...old,projectWorkspaces:{...old.projectWorkspaces,[project.id]:change(old.projectWorkspaces?.[project.id]??emptyProjectWorkspace)}}));
  }
  function changeStatus({project,task}:Entry,next:Status){
    updateTasks(project,items=>items.map(item=>item.id===task.id?recordTaskChanges(item,
      {...item,status:next,progress:progressForStatus(next,item.progress)},actor):item));
  }
  function add(project:Activity){
    setAdding(false);
    setDrawer({project,task:newProjectTask(project)});
  }
  const current=drawer?.project;
  const tasks=current?data.projectTasks?.[current.id]??[]:[];
  const info=current?data.projectWorkspaces?.[current.id]??emptyProjectWorkspace:emptyProjectWorkspace;
  const reload=async ()=>{
    if(!pending||await coreConfirm(t('Buang perubahan lokal dan muat ulang?','Discard local edits and reload?'))){
      setDrawer(undefined);reloadData();
    }
  };
  if(status==='loading')return <p role="status">{t('Memuat tugas…','Loading tasks…')}</p>;
  if(status==='unavailable')return <p role="alert">{t('Tugas tidak dapat dimuat. Periksa akses Project Management.','Tasks unavailable. Check Project Management access.')} <button onClick={reload}>{t('Coba lagi','Retry')}</button></p>;
  return <div className="th-tasks">
    <header><div><h1>{t('Tugas lintas proyek','Tasks across projects')}</h1>
      <small>{t('Terhubung dengan Project Management','Linked to Project Management')} · {saving?t('Menyimpan…','Saving…'):failed?t('Belum tersimpan','Unsaved'):canEdit?t('Tersimpan','Saved'):t('Hanya baca','Read only')}</small></div>
      <div className="th-actions">
        <button onClick={reload} disabled={saving} aria-label={t('Muat ulang','Refresh')}><RefreshCw size={16}/></button>
        {canEdit&&<button className="th-add" disabled={!projects.length||failed||saving} onClick={()=>{
          const project=projects.find(p=>p.id===projectId)??(projects.length===1?projects[0]:undefined);
          if(project)add(project);else setAdding(!adding);
        }}><Plus size={16}/>{t('Tambah tugas','New task')}</button>}
      </div>
    </header>
    {failed&&<div role="alert">{status==='conflict'?t('Proyek diubah pengguna lain. Muat ulang sebelum mengedit lagi.','Another user changed the project. Reload before editing.'):t('Perubahan belum dapat disimpan.','Unable to save changes.')}
      {status==='failed'&&<button onClick={retrySave}>{t('Coba lagi','Retry')}</button>}<button onClick={reload}>{t('Muat ulang','Reload')}</button></div>}
    {adding&&<div className="th-actions"><label>{t('Simpan tugas di proyek','Create task in project')} <select autoFocus value="" onChange={e=>{const p=projects.find(x=>x.id===e.target.value);if(p)add(p)}}>
      <option value="" disabled>{t('Pilih proyek','Choose project')}</option>
      {projects.map(p=><option key={p.id} value={p.id}>{p.name} · {p.year}</option>)}</select></label>
      <button onClick={()=>setAdding(false)}>{t('Batal','Cancel')}</button></div>}
    <div className="th-tools">
      <label><Search size={16}/><input type="search" aria-label={t('Cari tugas','Search tasks')} placeholder={t('Cari tugas, proyek, PIC, atau divisi','Search tasks, projects, people or divisions')} value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <select aria-label="Project" value={projectId} onChange={e=>{setProjectId(e.target.value);setAdding(false)}}>
        <option value="">{t('Semua proyek','All projects')}</option>
        {projects.map(p=><option key={p.id} value={p.id}>{p.name} · {p.year}</option>)}
      </select>
      <select aria-label={t('Kelompokkan menurut','Group by')} value={group} onChange={e=>setGroup(e.target.value)}>
        <option value="status">{t('Kelompok · Status','Group by status')}</option><option value="pic">{t('Kelompok · PIC','Group by assignee')}</option>
        <option value="priority">{t('Kelompok · Prioritas','Group by priority')}</option>
      </select>
      <div className="th-actions"><button aria-pressed={board} onClick={()=>setBoard(true)}><Columns3 size={16}/>Board</button>
        <button aria-pressed={!board} onClick={()=>setBoard(false)}><List size={16}/>{t('Daftar','List')}</button></div>
    </div>
    <div className="th-scopes">{views.map(v=><button key={v.id} aria-pressed={scope===v.id} onClick={()=>setScope(v.id)}>{v.title}<b>{matching.filter(r=>v.include(r.task)).length}</b></button>)}</div>
    {!visible.length?<p role="status">{!projects.length?t('Buat proyek di Project Management untuk mulai menambahkan tugas.','Create a project in Project Management to add tasks.'):t('Tidak ada tugas yang sesuai.','No matching tasks.')}</p>:
    <div className={board?'th-board':'th-list'}>
      {keys.map(k=><section key={k} data-state={group==='status'?k:''}>
        <h2><i/>{group==='status'?names[k as Status]:group==='priority'?priorities[k]:k}<b>{groups.get(k)!.length}</b></h2>
        {groups.get(k)!.map(entry=>{
          const {task,project}=entry;
          const parent=task.parentId&&data.projectTasks?.[project.id]?.find(p=>p.id===task.parentId);
          return <article key={project.id+'/'+task.id} data-state={task.status}>
            <button className="th-open" onClick={()=>setDrawer(entry)} disabled={failed}>
              <span><small>{project.name}{parent?' / '+parent.name:''}</small><strong>{task.name}</strong></span>
              <span><UserRound size={14}/>{task.pic||unassigned}</span>
              <span data-late={overdue(task)}><CalendarDays size={14}/>{task.endDate?dateFormat.format(new Date(task.endDate+'T00:00:00Z')):'—'}</span>
              <span><Flag size={13}/>{priorities[task.priority||'none']}</span>
              <span className="th-progress"><progress value={task.progress} max={100}/>{task.status==='done'?<CheckCheck size={16}/>:task.progress+'%'}</span>
            </button>
            <select aria-label={'Status · '+task.name} disabled={!canEdit||saving||failed} value={task.status} onChange={e=>changeStatus(entry,e.target.value as Status)}>
              {statuses.map(s=><option value={s} key={s}>{names[s]}</option>)}
            </select>
          </article>;
        })}
      </section>)}
    </div>}
    {drawer&&current&&(canEdit?<div className="ea-shell ea-workspace ea-pm th-dialog" data-motion="off">
      <ProjectTaskDrawer project={current} task={tasks.find(item=>item.id===drawer.task.id)??drawer.task} tasks={tasks} actor={actor}
        people={unique([...projects.map(p=>p.pic),...entries.map(e=>e.task.pic)])}
        divisions={unique([...projects.map(projectDivision),...entries.map(e=>e.task.division)])}
        fields={info.customFields??[]} team={info.team} records={info.records} returnToParent={false}
        onClose={()=>setDrawer(undefined)} onEditTask={task=>setDrawer({project:current,task})}
        onFieldsChange={customFields=>updateProject(current,old=>({...old,customFields}))}
        onUpdateRecord={record=>updateProject(current,old=>({...old,records:old.records.map(r=>r.id===record.id?record:r)}))}
        onUpdateTask={(id,change)=>updateTasks(current,items=>items.map(item=>item.id===id?change(item):item))}
        onAddSubtask={(parent,name)=>updateTasks(current,items=>[...items.map(item=>item.id===parent.id?taskActivity(item,actor,'Menambahkan subtask: '+name):item),
          taskActivity({...newProjectTask(current,parent),name},actor,'Subtask dibuat')])}
        onSave={task=>{
          updateTasks(current,items=>{
            const old=items.find(item=>item.id===task.id);
            const next=recordTaskChanges(old,task,actor);
            return old?items.map(item=>item.id===task.id?next:item):[...items,next];
          });
          setDrawer(undefined);
        }}
        onDelete={id=>{
          const removed=tasks.find(item=>item.id===id);
          updateTasks(current,items=>removeProjectTask(items,id).map(item=>item.id===removed?.parentId?taskActivity(item,actor,'Menghapus subtask: '+removed.name):item));
          setDrawer(undefined);
        }} onProjection={()=>setDrawer(undefined)}/>
    </div>:<dialog className="th-read" ref={el=>{if(el&&!el.open)el.showModal()}} onClose={()=>setDrawer(undefined)}>
      <small>{current.name}</small><h2>{drawer.task.name}</h2><p>{drawer.task.description}</p>
      <p>{drawer.task.pic} · {names[drawer.task.status]} · {drawer.task.endDate}</p>
      <button onClick={()=>setDrawer(undefined)}>{t('Tutup','Close')}</button>
    </dialog>)}
  </div>;
}
