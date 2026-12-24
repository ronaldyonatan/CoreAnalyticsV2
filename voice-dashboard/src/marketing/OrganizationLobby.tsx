import TaskWorkspace from '../lobby/TaskWorkspace';
import {dedicated,loginUrl,nativeUrl} from './dedicated';
import MyAccount from '../components/MyAccount';
import {changeMemberPassword} from './organizationApi';
import {useStudioTravel} from '../lobby/useStudioTravel';
import {useArchitectureTravel} from '../lobby/useArchitectureTravel';
import EnterpriseArchitecture from '../enterpriseArchitecture/EnterpriseArchitecture';
import UsageDashboard from './UsageDashboard';
import {DomainPolicy, WorkEmail} from './DomainPolicy';
import {QuotaChannels} from './QuotaChannels';
import {QuotaBell,QuotaDetails,useOrganizationQuota} from './OrganizationQuota';
import LobbyDashboardCatalog from '../lobby/LobbyDashboardCatalog';
import {Suspense,lazy,useCallback,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Building2,Check,LockKeyhole,Mail,UserPlus,ChevronRight,Copy,Plus,RefreshCw,Search,X} from 'lucide-react';
import UniverseScene from '../UniverseScene';
import Lobby, {type LobbyNode} from '../lobby/Lobby';
import FolderShell from '../lobby/FolderShell';
import DataStudioWorkspace from '../dataStudio/DataStudioWorkspace';
import {STUDIO_MODULES} from '../dataStudio/modules';
import {eaRoutes,studioRoutes} from '../menuAccess';
import OrganizationStudio from './OrganizationStudio';
import {roles} from './SignupPreview';
import type { Profile, Run, AccessGroup, OrgMember } from './organizationApi';
import './organization-lobby.css';

const OrganizationDashboards=lazy(()=>import('./OrganizationDashboards'));
const ptEaRoutes=[...new Set(Object.values(eaRoutes))];
type Org = NonNullable<Profile['active']>;
type Controls = {profile:Profile; org:Org; t:(a:string,b:string)=>string; run:Run; busy:boolean};
type Props = Controls & {notice:string;error:string;clear:()=>void};
const canManage = (org:Org, item:'Users'|'Groups & Access') =>
  !!org.members && (!dedicated || !!org.menu.Management?.includes(item));

function accessInfo(t:Controls['t'], internal:boolean|undefined) {
  return internal
    ? t('Select both permissions for a PT admin, then choose which menus they can assign.',
        'Centang keduanya untuk admin PT, lalu pilih menu yang boleh dibagikan.')
    : t('You can assign your own business menus to other members of this PT. Only internal admins can change administrative access.',
        'Anda dapat membagikan menu kerja yang Anda miliki kepada anggota lain di PT ini. Hanya admin internal yang dapat mengubah akses administrasi.');
}
function Storage({org,t}:Controls) {
  return <>
      {org.role==='Owner'&&<details className="org-team org-storage">
        <summary>{t('Organization storage','Penyimpanan organisasi')} · {org.storage?.ready?t('Ready','Siap'):t('Check required','Perlu diperiksa')}</summary>
        {org.storage?.ready ? <>
          <p>{org.storage.mode==='shared_schema'
            ? t('This organization has its own schema in a shared PostgreSQL database.','Organisasi ini memiliki schema sendiri di database PostgreSQL bersama.')
            : t('Dedicated database','Database khusus')}</p>
          <div className="su-row">Database <code>{org.storage.database}</code></div>
          <div className="su-row">Schema <code>{org.storage.schema}</code></div>
          <div className="su-row">{t('Schema version','Versi schema')} <span>v{org.storage.version}</span></div>
        </> : <p>{t('Storage could not be verified. Contact your administrator.','Penyimpanan belum dapat diverifikasi. Hubungi administrator.')}</p>}
      </details>}
  </>;
}

function Invitations({org,t,run,busy,profile}:Controls) {
  const [copied,setCopied] = useState('');
  const issued=profile.issued;
  const owner=org.role==='Owner';
  return <>
      {issued.map(i=><div className="org-code" key={i.code}>
        <div className="su-row">{i.email}<button className="su-link" onClick={async()=>{
          try {await navigator.clipboard.writeText(i.code);setCopied(i.code)}
          catch {setCopied('manual')}
        }}><Copy size={14}/>{copied===i.code?t('Copied','Disalin'):t('Copy','Salin')}</button></div>
        <code>{i.code}</code><p>{t('Copy before leaving. Valid once for 7 days. No email sent.','Salin sebelum keluar. Berlaku sekali selama 7 hari. Email tidak dikirim.')}</p>
        {copied==='manual'&&<p>{t('Please select the code and copy it.','Pilih dan salin kode secara manual.')}</p>}
      </div>)}
        {org.requests.map(r=><div className="org-code" key={r.id}>
          <b>{r.name}</b><p>{r.email} · {t('Email unverified. Confirm identity before approval.','Email belum terverifikasi. Pastikan identitas sebelum menyetujui.')}</p>
          <div className="su-row">
            <button className="su-link" disabled={busy} data-action="approve" onClick={()=>run('approve',{slug:org.slug,id:r.id})}><Check size={16}/>{t('Invite as Member','Undang sebagai Member')}</button>
            <button className="su-link" disabled={busy} data-action="reject" onClick={()=>run('reject',{slug:org.slug,id:r.id})}><X size={16}/>{t('Decline','Tolak')}</button>
          </div>
        </div>)}
    {!org.requests.length&&!org.invitations.length&&<p>{t('No pending invitations or requests.','Tidak ada undangan atau permintaan tertunda.')}</p>}
    {org.invitations.map(i=><div className="ol-line" key={i.email}>
      <div><strong>{i.email}</strong><p>{i.role}</p></div>
      {(owner||i.role!=='Admin')&&<>
        <button className="su-back" disabled={busy} onClick={()=>run('invite',{slug:org.slug,...i})}>{t('Resend email','Kirim ulang email')}</button>
        <button className="su-link" disabled={busy} onClick={()=>run('revoke',{slug:org.slug,email:i.email})}>{t('Revoke','Batalkan')}</button>
      </>}
    </div>)}
  </>;
}

function Person({person,org,t,busy,run,profile}:Controls & {person:OrgMember}) {
  const [role,setRole]=useState(person.role);
  const [enabled,setEnabled]=useState(person.enabled);
  const locked=person.readOnly||person.internal||profile.user.id===person.id||person.role==='Owner'||(person.role==='Admin'&&org.role!=='Owner');
  const names=org.groups?.filter(g=>g.members.includes(person.id)).map(g=>g.name);
  return <div className="ol-line">
    <div><strong>{person.name}</strong>
      {person.internal&&<small>{t('Internal administrator','Admin internal')}</small>}
      {person.temporary&&<small>{t('Password change required','Wajib ganti sandi')}</small>}<p>{person.email}</p>
      <small>{['Admin','Owner'].includes(person.role)?t('All menus','Semua menu'):names?.join(' · ')||t('No group','Belum ada grup')}</small></div>
    {locked?<span className="ol-badge">{person.readOnly&&<LockKeyhole size={13}/>}{person.role} · {person.enabled?t('Active','Aktif'):t('Inactive','Nonaktif')}</span>:<>
      <select aria-label={t('Role','Peran')+' '+person.name} value={role} onChange={e=>setRole(e.target.value)}>
        {roles.filter(r=>org.role==='Owner'||r!=='Admin').map(r=><option key={r}>{r}</option>)}
      </select>
      <label className="ol-check"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/>
        {enabled?t('Active','Aktif'):t('Inactive','Nonaktif')}</label>
      <button className="su-back" disabled={busy||(person.role===role&&person.enabled===enabled)}
        onClick={()=>run('member',{slug:org.slug,id:person.id,role,enabled})}>{t('Save','Simpan')}</button>
    </>}
  </div>;
}

function AddUser({org,t,run,busy,done}:Controls & {done:(invite:boolean)=>void}) {
  const [byEmail,setByEmail]=useState(false);
  const [role,setRole]=useState('Member');
  const quota=org.quota;
  const full=quota && quota.members>=quota.seats;
  return <form className="ol-add-user" onSubmit={async event=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    if(await run(byEmail?'invite':'create-user',{
      slug:org.slug,email:String(data.get('email'))+'@'+data.get('emailDomain'),name:data.get('name'),role,group:data.get('group')||null
    })) done(byEmail);
  }}>
    <header>
      <div><h2>{t('Add user','Tambah pengguna')}</h2>
        <span><LockKeyhole size={14}/>{org.name} · {org.slug}</span>
      </div>
      {quota&&<div className="ol-seats">
        <strong>{quota.members} / {quota.seats} {t('users','pengguna')}</strong>
        <progress value={quota.members} max={quota.seats}/>
      </div>}
    </header>
    <fieldset disabled={busy}>
      <div className="ol-methods">
        <button type="button" aria-pressed={!byEmail} data-method="create" onClick={()=>setByEmail(false)}>
          <UserPlus size={20}/><strong>{t('Create User','Buat pengguna')}</strong>
          <small>{t('Issue a temporary password for first sign-in.','Berikan sandi sementara untuk login pertama.')}</small>
        </button>
        {!dedicated && <button type="button" aria-pressed={byEmail} data-method="invite" onClick={()=>setByEmail(true)}>
          <Mail size={20}/><strong>{t('Invite by Email','Undang lewat email')}</strong>
          <small>{t('Send a single-use activation link valid for 7 days.','Kirim tautan aktivasi sekali pakai selama 7 hari.')}</small>
        </button>}
      </div>
      <div className="ol-user-fields">
        {!byEmail&&<label>{t('Full name','Nama lengkap')}<input name="name" required maxLength={80} autoComplete="off"/></label>}
        <WorkEmail domains={org.domains} t={t}/>
        <label>{t('Role','Peran')}<select name="role" value={role} onChange={e=>setRole(e.target.value)}>
          {roles.filter(r=>org.role==='Owner'||r!=='Admin').map(r=><option key={r}>{r}</option>)}
        </select></label>
        {role!=='Admin'&&canManage(org,'Groups & Access')&&<label>{t('Access group','Grup akses')}<select name="group">
          <option value="">{t('No menu access yet','Belum ada akses menu')}</option>
          {org.groups?.filter(g=>!g.readOnly).map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
        </select></label>}
      </div>
      <p>{full?t('No seats available.','Kuota pengguna penuh.'):role==='Admin'?
        t('Admin has full access within this organization only.','Admin mendapat akses penuh hanya di organisasi ini.'):
        t('Access is limited to this organization. Manage additional permissions in Groups & access.','Akses terbatas pada organisasi ini. Atur izin tambahan di Grup & akses.')}</p>
      {byEmail&&<p>{t('Local trial · Open the link on this Docker host.','Uji lokal · Buka tautan di komputer yang menjalankan Docker ini.')}</p>}
      <footer>
        <button type="button" className="su-back" onClick={()=>done(false)}>{t('Cancel','Batal')}</button>
        <button type="submit" className="ol-primary" disabled={full||!org.domains?.length}>{byEmail?t('Send invitation','Kirim undangan'):t('Create User','Buat pengguna')}</button>
      </footer>
    </fieldset>
  </form>;
}

function People(props:Controls) {
  const [adding,setAdding]=useState(false);
  const {org,t,profile}=props;
  const [invite,setInvite]=useState(!!profile.issued.length||!!org.requests.length);
  const [search,setSearch]=useState('');
  const members=org.members!.filter(m=>(m.name+' '+m.email).toLowerCase().includes(search.trim().toLowerCase()));
  if(adding) return <AddUser {...props} done={invited=>{setAdding(false);setInvite(invited);setSearch('')}}/>;
  return <>
    <div className="ol-people-tools">
    <div className="su-toggle">
      <button data-tab="members" aria-pressed={!invite} onClick={()=>setInvite(false)}>{t('Members','Anggota')} · {org.members!.length}</button>
      {!dedicated && <button data-tab="invite" aria-pressed={invite} onClick={()=>setInvite(true)}>{t('Invitations & requests','Undangan & permintaan')} · {org.invitations.length+org.requests.length}</button>}
    </div>
    <button className="ol-primary" data-action="add-user" disabled={props.busy} onClick={()=>setAdding(true)}><UserPlus size={16}/>{t('Add User','Tambah pengguna')}</button>
    </div>
    {invite?<Invitations {...props}/>:<>
      <label className="su-input"><Search size={16}/><input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder={t('Find by name or email','Cari nama atau email')}/></label>
      <p>{dedicated?t('Roles describe the member’s work. Permissions come from Groups & Access for this PT only.','Peran menunjukkan fungsi anggota. Izin diatur melalui Grup & akses dan hanya berlaku di PT ini.'):
        t('Owners and admins have all menus. Assign everyone else in Groups & Access. Deactivation only affects this organization.','Owner dan Admin memiliki semua menu. Atur akses anggota lain di Grup & Akses. Menonaktifkan anggota hanya berlaku di organisasi ini.')}</p>
      {members.map(m=><Person key={m.id+m.role+m.enabled} person={m} {...props}/>)}
      {!members.length&&<p>{t('No matching members.','Anggota tidak ditemukan.')}</p>}
    </>}
  </>;
}

function GroupForm({org,t,run,busy,group,done,profile}:Controls & {group?:AccessGroup;done:()=>void}) {
  const [name,setName]=useState(group?.name||'');
  const [routes,setRoutes]=useState(group?.routes||[]);
  const [members,setMembers]=useState(group?.members||[]);
  const [confirm,setConfirm]=useState(false);
  const [search,setSearch]=useState('');
  const toggle=(list:string[],key:string)=>list.includes(key)?list.filter(x=>x!==key):[...list,key];
  const available=org.members!.filter(m=>!m.readOnly&&(!['Owner','Admin'].includes(m.role)||members.includes(m.id)));
  const visible=available.filter(m=>(m.email+' '+m.name).toLowerCase().includes(search.toLowerCase()));
  const stale=group && !org.groups!.some(g=>!g.readOnly&&g.id===group.id&&g.revision===group.revision);
  const privileged=dedicated&&routes.some(r=>org.menu.Management?.includes(r));
  const management=dedicated&&profile.internalAdmin&&org.menu.Management;
  return <form className="ol-editor" data-pt={dedicated||undefined} onSubmit={async e=>{
    e.preventDefault();
    if(!stale && !confirm && await run('save-group',{slug:org.slug,id:group?.id,revision:group?.revision,name,routes,members})) done();
  }}>
    <label>{t('Group name','Nama grup')}<input required name="groupName" value={name} maxLength={80} placeholder="Finance" onChange={e=>setName(e.target.value)}/></label>
    {management&&<fieldset className="ol-admin-access">
      <legend><LockKeyhole size={14}/>{t('PT administration','Administrasi PT')}</legend>
      <p>{accessInfo(t,true)}</p>
      <div>{management.map(r=><label key={r} className="ol-check">
        <input type="checkbox" value={r} checked={routes.includes(r)} onChange={()=>setRoutes(toggle(routes,r))}/>
        <span><b>{r==='Users'?t('Users','Pengguna'):t('Groups & Access','Grup & akses')}</b>
          <small>{r==='Users'?t('Create, edit and deactivate members','Buat, ubah, dan nonaktifkan anggota'):
            t('Manage groups and assign selected menus','Kelola grup dan bagikan menu terpilih')}</small>
        </span>
      </label>)}</div>
      {privileged&&<p role="status">{t('Applies to every member of this group in this PT only. Only internal admins can grant these permissions.','Berlaku untuk semua anggota grup di PT ini saja. Hanya admin internal yang dapat memberikan izin ini.')}</p>}
    </fieldset>}
    <div className="ol-columns">
      <section><strong>{t('Menu access','Akses menu')} · {routes.filter(r=>!dedicated||!org.menu.Management?.includes(r)).length}</strong>
        {Object.entries(org.menu).filter(([mod])=>!dedicated||mod!=='Management').map(([mod,items])=><fieldset key={mod}>
          <legend>{mod}</legend>
          {items.map(r=><label key={r} className="ol-check"><input type="checkbox" value={r} checked={routes.includes(r)} onChange={()=>setRoutes(toggle(routes,r))}/>{r}</label>)}
        </fieldset>)}
        {dedicated&&<small className="ol-availability">{t(
          'Workspace uses Enterprise Architecture for tasks. Linking a deck requires both, Presentation Designer and Meeting Presentation. Email Invitations covers @jec.co.id. For other domains, also grant External Guests.',
          'Tugas Workspace memakai Enterprise Architecture. Untuk menautkan slide, tambahkan Presentation Designer dan Meeting Presentation. Email Invitations mencakup @jec.co.id. Untuk domain lain, tambahkan External Guests.')}</small>}
        {dedicated&&org.menu['Enterprise Architecture']&&<small className="ol-availability"><LockKeyhole size={14}/>{t('Enterprise Architecture grants access to view and edit the entire PT workspace, including projects.','Enterprise Architecture memberi akses baca dan ubah seluruh ruang EA PT, termasuk proyek.')}</small>}
      </section>
      <section><strong>{t('Members','Anggota')} · {members.length}</strong>
        <input type="search" placeholder={t('Search members','Cari anggota')} value={search} onChange={e=>setSearch(e.target.value)}/>
        {visible.map(m=><label key={m.id} className="ol-check"><input type="checkbox" value={m.id} checked={members.includes(m.id)} onChange={()=>setMembers(toggle(members,m.id))}/>
          <span>{m.name}{!m.enabled&&t(' (inactive)',' (nonaktif)')}<small>{m.email}</small></span></label>)}
        {!visible.length&&<p>{dedicated?t('No eligible members found.','Tidak ada anggota yang dapat dipilih.'):t('No matching members. Owners and admins already have full access.','Anggota tidak ditemukan. Owner dan Admin sudah memiliki akses penuh.')}</p>}
        <p>{t('Members receive the combined permissions of all their groups.','Anggota memperoleh gabungan izin dari semua grupnya.')}</p>
      </section>
    </div>
    {stale&&<p className="su-error">{t('This group changed. Reopen the editor.','Grup berubah. Buka ulang editor.')}</p>}
    <footer>
      {confirm?<><p>{t('Delete this group and revoke its grants?','Hapus grup dan cabut izinnya?')}</p>
        <button type="button" className="su-back" onClick={()=>setConfirm(false)}>{t('Cancel','Batal')}</button>
        <button type="button" className="ol-primary" disabled={busy||stale} onClick={async()=>{if(await run('delete-group',{slug:org.slug,id:group!.id,revision:group!.revision}))done()}}>{t('Confirm deletion','Ya, hapus')}</button>
      </>:<>
        {group&&<button type="button" className="su-link" onClick={()=>setConfirm(true)}>{t('Delete group','Hapus grup')}</button>}
        <button type="button" className="su-back" onClick={done}>{t('Cancel','Batal')}</button>
        <button className="ol-primary" type="submit" disabled={busy||!name.trim()||stale}>{t('Save access','Simpan akses')}</button>
      </>}
    </footer>
  </form>;
}

function Groups(props:Controls) {
  const {t,org}=props;
  const [draft,setDraft]=useState<AccessGroup|'new'|null>(null);
  if(draft) return <GroupForm {...props} group={draft==='new'?undefined:draft} done={()=>setDraft(null)}/>;
  return <>
    <div className="su-row"><strong>{t('Access groups','Grup akses')} · {org.groups!.length}</strong>
      <button className="ol-primary" data-action="new-group" onClick={()=>setDraft('new')}><Plus size={16}/>{t('New group','Grup baru')}</button></div>
    {dedicated&&<p>{accessInfo(t,props.profile.internalAdmin)}</p>}
    {!org.groups!.length&&<p>{t('Create a group to choose menus and assign members.','Buat grup untuk memilih menu dan menambahkan anggota.')}</p>}
    {org.groups!.map(g=><button key={g.id} className="ol-line" data-group={g.name} disabled={g.readOnly} onClick={()=>setDraft(g)}>
      <div><strong>{g.name}</strong><p>{g.routes.join(' · ')||t('No menus','Belum ada menu')}</p></div>
      <span>{g.members.length} {t('members','anggota')}</span>{g.readOnly?<LockKeyhole size={16}/>:<ChevronRight size={17}/>}
    </button>)}
  </>;
}

export default function OrganizationLobby(props:Props) {
  const {org,profile,run,busy,t,clear,error,notice}=props;
  const [panel,setPanel]=useState<string|null>(profile.issued.length?'users':null);
  const [workspaceDirty,setWorkspaceDirty]=useState(false);
  const [workspaceBusy,setWorkspaceBusy]=useState(false);
  const [studio,setStudio]=useState(false);
  const [eaPage,setEaPage]=useState<'architecture'|'home'>('home');
  const {architectureEntering,architectureIntro,architectureReturning,enterArchitecture,returnFromArchitecture}
    = useArchitectureTravel(setEaPage);
  const architecture=dedicated&&org.menu['Enterprise Architecture']?.includes('Enterprise Architecture');
  const workspace=dedicated && !!org.menu.Workspace?.includes('Workspace');
  const canDesign=workspace && org.menu.Workspace.includes('Presentation Designer');
  const canTasks=workspace && !!architecture;
  const showArchitecture=architecture&&(architectureEntering||eaPage==='architecture');
  const [accountBusy,setAccountBusy]=useState(false);
  const showStudioPage=useCallback(()=>setStudio(true),[]);
  const showLobbyPage=useCallback(()=>setStudio(false),[]);
  const {studioEntering,studioReturning,startStudioTravel,returnFromStudio}=useStudioTravel(showStudioPage,showLobbyPage);
  const origin=useRef<DOMRect|null>(null);
  const open=(key:string|null)=>{
    origin.current=document.activeElement?.getBoundingClientRect()??null;
    clear(); setPanel(key);
  };
  const grants=org.menu['Data Studio']||[];
  const routes=STUDIO_MODULES.flatMap(({id,label})=>id!=='overview'&&grants.includes(label)?[studioRoutes[id]]:[]);
  const design=routes.includes(studioRoutes.designer);
  const library=org.menu.Dashboards?.includes('Dashboard Library');
  const usage=dedicated&&org.menu.Dashboards?.includes('Usage Dashboard');
  const usageTitle=t('Usage Dashboard','Dashboard Pemakaian');
  const access={actor:profile.user.id,slug:org.slug,t};
  // Only a bound Studio can resolve the member photo through the active organization.
  const memberProfile={name:profile.user.name, detail:org.name, userId:org.nativeStudio ? profile.user.id : undefined};
  const waiting = !!org.studioState && !org.nativeStudio;
  const pendingLabel = org.studioState==='retry' ? t('Retrying automatically','Mencoba ulang otomatis')
    : org.studioState==='queued' ? t('Queued','Dalam antrean') : t('Preparing','Sedang disiapkan');
  const startStudio=()=>{if(!waiting&&routes.length){clear();startStudioTravel()}};
  const showLibrary=()=>{if(!waiting)open(!library&&usage?'usage':'Dashboards')};
  const manageUsers=canManage(org,'Users');
  const manageGroups=canManage(org,'Groups & Access');
  const quota=useOrganizationQuota(org.quota,profile.user.id,org.slug);
  const title=t('My organization','Organisasi saya');
  const node=(id:string,label:string,description:string,symbol:string,action:()=>void):LobbyNode=>({id,label,description,symbol,action});
  const planned=(id:string):LobbyNode|null=>org.modules.includes(id)?{
    id:id.toLowerCase().replaceAll(' ','-'),label:id,description:org.menu[id].join(' · '),comingSoon:true,
  }:null;
  const studioNode=(id:string,description:string,symbol:string,action:()=>void):LobbyNode=>({
    id,label:id,symbol,action,pendingLabel:waiting?pendingLabel:undefined,
    description:waiting?t('Access will open automatically when ready.','Akses terbuka otomatis setelah siap.'):description,
  });
  const organizationNode=node('organization',title,org.name+' · '+org.role,'◎',()=>open('organization'));
  const nodes:(LobbyNode|null)[]=[
    library||usage?studioNode('Dashboards',library?t('Explore your dashboards and insights','Jelajahi dashboard dan insight Anda'):usageTitle,'▦',showLibrary):planned('Dashboards'),
    dedicated?node('account',t('My Account','Akun Saya'),t('Manage profile and security','Kelola profil dan keamanan'),'◎',()=>open('account')):organizationNode,
    manageUsers?node('users',t('Users','Pengguna'),dedicated?t('Manage members','Kelola anggota'):t('Manage users and invitations','Kelola pengguna dan undangan'),'♙',()=>open('users')):null,
    routes.length?studioNode('Data Studio',t('Connect, process and visualize data','Hubungkan, olah dan visualisasikan data'),'◈',startStudio):null,
    manageGroups?node('groups',t('Groups & access','Grup & akses'),t('Manage groups and permissions','Kelola grup dan izin akses'),'◉',()=>open('groups')):null,
    canTasks||canDesign?node('workspace','Workspace',
      [canTasks?t('Tasks across projects','Tugas lintas proyek'):'',canDesign?'Presentation Designer':''].filter(Boolean).join(' · '),
      '▤',()=>open('workspace')):dedicated?organizationNode:planned('Workspace'),
  ];
  const eaNode=architecture?node('architecture','Enterprise Architecture',
    t('Strategy, KPIs, annual plans and projects','Strategi, KPI, RKAT dan proyek'),'◇',enterArchitecture):dedicated?null:planned('Enterprise Architecture');
  for(const extra of [eaNode,planned('Project Management'),planned('CORA')]) {
    if (!extra) continue;
    if(nodes.length<7) nodes.push(extra);
    else {
      const slot=nodes.indexOf(null);
      if(slot>=0)nodes[slot]=extra;
    }
  }
  const controls=<>
    {quota&&<QuotaBell q={quota} t={t} open={()=>open('organization')}/>}
    <label className="org-picker"><Building2 size={15} aria-hidden="true"/>
      <select className="studio-header-button org-switch" aria-label={t('Active organization','Organisasi aktif')}
        title={org.name+' · '+org.role} data-org="active" value={org.slug} disabled={busy} onChange={e=>{
          const value=e.target.value;
          if(dedicated && profile.internalAdmin && value===':native') location.replace(nativeUrl);
          else if(value===':manage') open('organization');
          else if(value!==org.slug) void run('switch',{slug:value});
        }}>
        <optgroup label={t('My organizations','Organisasi saya')}>
          {dedicated && profile.internalAdmin && <option value=":native">{t('Main Lobby','Lobby utama')}</option>}
          {profile.organizations.filter(o=>profile.internalAdmin||o.slug===org.slug).map(o=><option key={o.slug} value={o.slug}>{o.name} · {profile.internalAdmin?t('Internal Admin','Admin Internal'):o.role}</option>)}
        </optgroup>
        <optgroup label={t('Actions','Tindakan')}>
          <option value=":manage">{manageUsers||manageGroups?t('Manage organization','Kelola organisasi'):title}</option>
        </optgroup>
      </select>
    </label>
    <button type="button" className="studio-header-button" disabled={busy} data-action="refresh" aria-label={t('Refresh','Muat ulang')} onClick={()=>run('session')}><RefreshCw size={15}/></button>
  </>;
  const feedback=error?<p role="alert">{error}</p>:notice?<p role="status">{notice}</p>:null;
  const boards=(view:boolean)=>org.nativeStudio
    ? <LobbyDashboardCatalog userId={org.slug+'/'+profile.user.id} canStudio
        legacy={usage?[{id:'usage',label:usageTitle}]:[]} onOpenLegacy={id=>{if(usage&&id==='usage')open('usage')}}/>
    : <Suspense fallback={<p role="status">{t('Loading…','Memuat…')}</p>}>
    <OrganizationDashboards {...access} name={org.name} library={view}/>
  </Suspense>;
  const current=panel==='organization'?organizationNode:panel==='usage'&&usage?node('usage',usageTitle,org.name,'▥',()=>open('usage')):nodes.find(n=>n?.id===panel);
  return createPortal(<UniverseScene>
    <div data-step="home" className="org-unified">
      {(!studio||studioEntering||studioReturning)&&(!showArchitecture||architectureEntering||architectureReturning)&&<Lobby organization={{profile:memberProfile,controls,nodes,paused:!!panel}} name={profile.user.name} user={null}
          architectureEntering={architectureEntering||!!studioEntering} architectureReturning={architectureReturning||studioReturning}
          canStudio={!!routes.length} onStudio={startStudio} onDashboards={showLibrary}
          authorizedRoutes={[]} activeRoute="" onPasswordChanged={()=>{}} onLogout={()=>run('logout')}/>}
      {showArchitecture&&<div data-core-route="enterprise_architecture">
        <EnterpriseArchitecture authorizedRoutes={ptEaRoutes} userId={profile.user.id} userName={profile.user.name}
          organizationName={org.name} preparing={architectureEntering&&eaPage!=='architecture'}
          intro={architectureIntro} returning={architectureReturning} onExit={returnFromArchitecture}/>
      </div>}
      {(studio||studioEntering)&&<DataStudioWorkspace inUniverse profile={memberProfile} authorizedRoutes={routes}
        transition={studioReturning||studioEntering} onExit={returnFromStudio}
        organization={{name:org.name,render:org.nativeStudio?undefined:(id,select)=>id==='designer'?boards(false):
          <div className="su-page ol-page ol-studio org-content">
            <OrganizationStudio {...access} module={id} select={select} onDesign={design?()=>select('designer'):undefined}/>
          </div>}}/>}
      {!panel&&error&&<div className="org-feedback">{feedback}</div>}
      {current&&!current.comingSoon&&<section className="studio-workspace is-full-page lobby-folder-workspace">
        <FolderShell title={current.label} glyph={current.symbol} originRef={origin} busy={busy||accountBusy||workspaceBusy}
          dirty={panel==='workspace'&&workspaceDirty} onClose={()=>{setWorkspaceDirty(false);setWorkspaceBusy(false);open(null)}}
          className={panel==='workspace'?'task-hub-folder':panel==='Dashboards'?'org-library':panel==='account'?'lobby-account-folder':'org-management'}>
          {panel==='workspace'&&(canTasks||canDesign)?<TaskWorkspace key={org.slug+'/'+profile.user.id}
            actor={{id:profile.user.id,name:profile.user.name}} en={t('en','id')==='en'}
            canTasks={canTasks} canDesign={canDesign} dirty={setWorkspaceDirty} busy={setWorkspaceBusy}/>:
            panel==='account'&&dedicated?<MyAccount open embedded onBusyChange={setAccountBusy}
            user={{user_id:profile.user.id,username:profile.user.email,display_name:profile.user.name}}
            organization={{name:org.name,role:org.role,changePassword:profile.internalAdmin?undefined:
              (current,next)=>changeMemberPassword(profile.user.id,current,next,t('en','id')==='en')}}
            onPasswordChanged={()=>location.replace(loginUrl)} onClose={()=>open(null)}/>:
           panel==='Dashboards'&&library?boards(true):<div className="su-page ol-page org-content">
             {panel!=='usage'&&<div className="ol-context"><strong>{org.name} · {org.role}</strong>{feedback}</div>}
            {panel==='usage'&&usage?<UsageDashboard {...access} name={org.name} />:panel==='organization'?<>
              <div className="su-example"><Building2/><div><strong>{org.name}</strong> · {org.slug}<br/>{profile.user.name} · {profile.user.email}<br/>{org.settings.zone} · {org.settings.currency} · {org.count} {t('active members','anggota aktif')}</div></div>
              {usage&&<button type="button" className="ol-line" onClick={()=>open('usage')}><strong>{usageTitle}</strong><ChevronRight size={17}/></button>}
              {org.role==='Owner'&&<DomainPolicy {...props}/>}
              {quota&&<QuotaDetails q={quota} t={t}/>}
              {quota&&org.role==='Owner'&&<QuotaChannels key={org.slug+profile.user.id} {...access}/>}
              {profile.pending.map(slug=><p key={slug}>{slug} · {t('Pending approval','Menunggu persetujuan')}</p>)}
              {!org.modules.length&&<p>{t('Ask your admin for menu access.','Minta admin memberikan akses menu.')}</p>}
              {org.modules.map(id=><div className="ol-line" key={id}><strong>{id}</strong><div>{org.menu[id].join(' · ')}</div>
                {(id!=='Data Studio'&&id!=='Dashboards'&&id!=='Management'&&!(workspace&&id==='Workspace')&&!(architecture&&id==='Enterprise Architecture')||id==='Dashboards'&&org.menu[id].includes('Executive Briefing'))&&
                  <small>{id==='Dashboards'?'Executive Briefing · ':''}{t('Coming soon','Segera hadir')}</small>}</div>)}
              <Storage {...props}/>
            </>:panel==='users'&&manageUsers?<>{quota&&quota.members>=quota.seats*.8&&<QuotaDetails q={quota} t={t}/>}<People {...props}/></>:panel==='groups'&&manageGroups?<Groups {...props}/>:null}
          </div>}
        </FolderShell>
      </section>}
    </div>
  </UniverseScene>,document.body);
}
