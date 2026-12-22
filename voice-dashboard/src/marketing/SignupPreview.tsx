import {DomainPolicy} from './DomainPolicy';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Building2, ChartColumn, Check, ChevronRight, Database, Eye, EyeOff,
  FlaskConical, Globe2, Layers, ListChecks, Mail, Network, Orbit, Plus, RefreshCw, Rocket, Sparkles,
  Ticket, Trash2, Upload, User, UserPlus, X } from 'lucide-react';
import logo from '../../img/logohorizontal.png';
import SignupOrbit from './SignupOrbit';
import type { Profile, Run } from './organizationApi';
import './signup-preview.css';

type Step = 'account'|'verify'|'path'|'create'|'join'|'requested'|'modules'|'team'|'review'|'lobby';
type Journey = 'create'|'join'|'demo';
type Invite = { email: string; role: string };
export const roles = ['Member','Analyst','Executive','Admin','Guest'];
export const modules = [
  { name:'Dashboards', icon:ChartColumn, en:'Monitor business performance', id:'Pantau kinerja bisnis', metric:['Visits','Kunjungan'], values:['4,580','5,210','5,840'] },
  { name:'Data Studio', icon:Database, en:'Connect and prepare data', id:'Hubungkan dan olah data', metric:['Datasets','Dataset'], values:['8','11','14'] },
  { name:'Enterprise Architecture', icon:Network, en:'Map processes and systems', id:'Petakan proses dan sistem', metric:['Processes','Proses'], values:['17','21','26'] },
  { name:'Project Management', icon:Layers, en:'Plan projects and milestones', id:'Atur proyek dan target', metric:['Projects','Proyek'], values:['3','4','6'] },
  { name:'Workspace', icon:ListChecks, en:'Organize team tasks', id:'Kelola tugas tim', metric:['Tasks completed','Tugas selesai'], values:['43','59','74'] },
  { name:'CORA', icon:Sparkles, en:'Explore executive insights', id:'Telusuri wawasan bisnis', metric:['Revenue growth','Pertumbuhan pendapatan'], values:['+4.1%','+6.5%','+8.2%'] },
];
const regions: Record<string, [string,string]> = {
  Indonesia:['Asia/Jakarta','IDR'], Singapore:['Asia/Singapore','SGD'], Malaysia:['Asia/Kuala_Lumpur','MYR'],
  Australia:['Australia/Sydney','AUD'], 'United States':['America/New_York','USD'],
};
const initialOrg = {name:'',slug:'',industry:'Healthcare',size:'11–50',country:'Indonesia',zone:'Asia/Jakarta',currency:'IDR',language:'Bahasa Indonesia'};
const sampleOrg = {...initialOrg,name:'Nusantara Vision',slug:'nusantara-vision',size:'201–500'};
const sampleMember = {email:'',role:roles[0]};
const slugify = (name:string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,40).replace(/^-|-$/g,'');
const otp = () => String(Math.floor(100000+Math.random()*900000));
export const stars = Array.from({length:200},(_,n)=>`${(n*71.13)%100}vw ${(n*n*57.87)%100}vh ${n%3}px rgba(174,231,255,${.22+n%5*.13})`).join(',');

type Onboarding = {
  profile:Profile; run:Run; en:boolean; setEn:(next:boolean)=>void;
  busy:boolean; error:string; clear:()=>void; close:()=>void;
};

export default function SignupPreview({live}:{live?:Onboarding}) {
  const [previewEn, setPreviewEn] = useState(true);
  const en = live?.en ?? previewEn;
  const setEn = live?.setEn ?? setPreviewEn;
  const t = (english:string,indonesian:string) => en ? english : indonesian;
  const [step, setStep] = useState<Step>(live?'path':'account');
  const [journey, setJourney] = useState<Journey>('create');
  const [account, setAccount] = useState({name:live?.profile.user.name??'',email:live?.profile.user.email??'',password:'',confirm:''});
  const [showPassword, togglePassword] = useState(false);
  const [code, setCode] = useState(otp);
  const [pin, setPin] = useState('');
  const [org, setOrg] = useState(initialOrg);
  const [image, setImage] = useState('');
  const [join, setJoin] = useState('');
  const [request, setRequest] = useState(false);
  const [selection, select] = useState([0,1]);
  const [invites, setInvites] = useState<Invite[]>([sampleMember]);
  const [error, setError] = useState('');
  const [active, setActive] = useState(0);
  const [quarter, setQuarter] = useState(2);
  const title = useRef<HTMLHeadingElement>(null);
  const created = journey==='create';
  const company = created ? org.name.trim() : journey==='join' ? sampleOrg.name : 'Orion Health';
  const role = created ? 'Owner' : journey==='demo' ? 'Guest' : 'Analyst';
  const picked = created ? selection : journey==='join' ? [0,1,4] : modules.map((_,i)=>i);
  const domain=account.email.split('@')[1]?.toLowerCase();
  const team = invites.filter(i=>i.email.trim());
  const progress = step==='account'?0:step==='verify'?1:['review','lobby'].includes(step)?3:2;
  const steps = live ? [t('Account','Akun'),t('Organization','Organisasi'),t('Modules','Modul'),t('Team','Tim'),t('Review','Tinjau')] : [t('Account','Akun'),t('Verify','Verifikasi'),t('Organization','Organisasi'),'Lobby'];
  const current = live ? step==='review'?4:step==='team'?3:step==='modules'?2:1 : progress;
  const headings:Record<Step,[string,string]> = {
    account:[t('Create your account','Buat akun Anda'),t('Use sample details to try the sign-up flow.','Gunakan data contoh untuk mencoba pendaftaran.')],
    verify:[t('Verify your email','Verifikasi email'),t('Enter the sample code for ','Masukkan kode contoh untuk ')+account.email],
    path:[t('Choose your journey','Pilih langkah Anda'),t('How would you like to use CoreAnalytics?','Bagaimana Anda ingin menggunakan CoreAnalytics?')],
    create:[t('Set up your organization','Atur organisasi Anda'),t('You will be the first organization owner.','Anda akan menjadi pemilik pertama organisasi ini.')],
    join:[t('Join an organization','Gabung organisasi'),live?account.email:t('Try joining the sample team at Nusantara Vision.','Coba bergabung dengan tim contoh Nusantara Vision.')],
    requested:[t('Request simulated','Permintaan disimulasikan'),t('In a live account, an admin would review your request before granting access.','Pada akun aktif, admin akan meninjau permintaan sebelum memberi akses.')],
    modules:[t('Personalize your Lobby','Sesuaikan Lobby'),t('Choose one or more modules to preview.','Pilih satu atau beberapa modul untuk dicoba.')],
    team:[t('Invite your team','Undang tim Anda'),live?t('You will receive one-time codes to share. No email is sent.','Anda akan mendapat kode sekali pakai untuk dibagikan. Email tidak dikirim.'):t('Preview team roles. No invitations will be sent.','Simulasikan peran tim. Undangan tidak akan dikirim.')],
    review:[t('Ready to launch','Siap memulai'),live&&created?t('Confirm to save this organization locally.','Konfirmasi untuk menyimpan organisasi di database lokal.'):t('Review your setup before opening the simulated Lobby.','Periksa pengaturan sebelum membuka simulasi Lobby.')],
    lobby:[t('Welcome, ','Selamat datang, ')+account.name.trim().split(/\s+/)[0],t('Select a module to explore sample data.','Pilih modul untuk menjelajahi data contoh.')],
  };
  function go(next:Step) { live?.clear(); setError(''); setStep(next); }
  useEffect(()=>{
    title.current?.focus({preventScroll:true});
    window.scrollTo(0,0);
  },[step]);
  useEffect(()=>()=>{ if(image) URL.revokeObjectURL(image); },[image]);
  function back() {
    if (live && step==='path') return live.close();
    const previous:Partial<Record<Step,Step>> = {verify:'account',path:'verify',create:'path',join:'path',
      requested:'join',modules:'create',team:'modules',review:created?'team':journey==='join'?'join':'path',lobby:'review'};
    go(previous[step]??'account');
  }
  function submit(e:FormEvent) {
    e.preventDefault();
    if (live && step==='join') {
      return void live.run(request?'request':'join',request?{slug:join.trim().toLowerCase()}:{code:join.trim()});
    }
    if (live && step==='review' && created) {
      return void live.run('create',{...org,modules:picked.map(i=>modules[i].name),team,logo:image});
    }
    if(step==='account') {
      if(!account.name.trim())return setError(t('Enter your name.','Masukkan nama Anda.'));
      if(account.password!==account.confirm)return setError(t('Passwords do not match.','Konfirmasi kata sandi tidak sama.'));
      setPin('');setCode(otp());togglePassword(false);go('verify');
    } else if(step==='verify') {
      if(pin!==code)return setError(t('Enter the six digits shown above.','Masukkan enam angka yang tertera di atas.'));
      setAccount({...account,password:'',confirm:''});go('path');
    } else if(step==='create') {
      if(live&&!live.profile.domainProof?.verified)return setError(t('Verify your domain first.','Verifikasi domain Anda terlebih dahulu.'));
      if(!org.name.trim())return setError(t('Enter an organization name.','Masukkan nama organisasi.'));
      if(!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(org.slug))return setError(t('Use lowercase letters, numbers and single hyphens for the ID.','Gunakan huruf kecil, angka, dan tanda hubung tunggal untuk ID.'));
      go('modules');
    } else if(step==='join') {
      if(join.trim().toLowerCase()!==(request?sampleOrg.slug:'orbit-26'))return setError(t('Use the sample shown above.','Gunakan contoh yang tertera di atas.'));
      go(request?'requested':'review');
    } else if(step==='modules') {
      if(!selection.length)return setError(t('Choose at least one module.','Pilih minimal satu modul.'));
      go('team');
    } else if(step==='team') {
      const emails = [account.email,...team.map(i=>i.email)].map(v=>v.trim().toLowerCase());
      if(live&&emails.some(address=>address.split('@')[1]!==domain))return setError(t('Use an email ending in @','Gunakan alamat email dengan domain @')+domain);
      if(new Set(emails).size!==emails.length)return setError(t('Each member needs a different email, including yours.','Gunakan email berbeda untuk tiap anggota, termasuk Anda.'));
      go('review');
    } else if(step==='review') {
      setActive(picked[0]);setQuarter(2);go('lobby');
    }
  }
  function setInvite(index:number,changes:Partial<Invite>) {
    setInvites(invites.map((member,i)=>i===index?{...member,...changes}:member));
  }
  function dropdown(key:keyof typeof initialOrg,label:string,values:string[]) {
    return <label>{label}<select value={org[key]} onChange={e=>{
      const v=e.target.value;
      setOrg(key==='country'?{...org,country:v,zone:regions[v][0],currency:regions[v][1]}:{...org,[key]:v});
    }}>{values.map(v=><option key={v}>{v}</option>)}</select></label>;
  }
  const sample = (action:()=>void) => !live && <button type="button" className="su-link" onClick={()=>{setError('');action()}}><Sparkles size={15}/>{t('Use sample data','Isi data contoh')}</button>;
  const options = [
    {path:'create',icon:Building2,label:t('Create organization','Buat organisasi'),text:t('Set up a new space and invite your team.','Siapkan ruang baru dan undang tim Anda.')},
    {path:'join',icon:UserPlus,label:t('Join organization','Gabung organisasi'),text:t('Use an invitation code or request access.','Gunakan kode undangan atau minta akses.')},
    {path:'demo',icon:Orbit,label:t('Explore demo','Jelajahi demo'),text:t('Visit Orion Health with six sample modules.','Kunjungi Orion Health dengan enam modul contoh.')},
  ] as const;
  const action:Partial<Record<Step,string>>={
    account:t('Create account','Buat akun'),verify:t('Verify email','Verifikasi email'),create:t('Continue','Lanjutkan'),
    join:request?t('Request access','Minta akses'):t('Join organization','Gabung organisasi'),
    modules:t('Continue','Lanjutkan'),team:team.length?t('Review invitations','Tinjau undangan'):t('Skip for now','Lewati dulu'),
    review:live&&created?t('Create organization','Buat organisasi'):t('Launch preview Lobby','Buka simulasi Lobby')
  };
  const brand = (name:string) => <span className="su-brand">{image&&created?<img src={image} alt=""/>:name.slice(0,2).toUpperCase()}</span>;
  const selected=modules[active];
  return <div className="ca-landing su-page" data-landing-page="true" data-theme="cosmic-black" lang={en?'en':'id'}>
    <div className="su-sky" aria-hidden="true"><i style={{boxShadow:stars}}/></div>
    <header className="su-top">
      <a href="/" aria-label="CoreAnalytics home"><img src={logo} alt="CoreAnalytics"/></a>
      <div><span className="su-preview"><FlaskConical size={15}/>{live?'Docker '+t('local','lokal'):t('Local preview','Simulasi lokal')}</span>
        <button type="button" className="su-link" onClick={()=>setEn(!en)} aria-label={t('Bahasa Indonesia','English')}><Globe2 size={16}/>{en?'ID':'EN'}</button>
        <a className="su-exit" href="/" aria-label={t('Back to home','Kembali ke beranda')}><X size={20}/></a>
      </div>
    </header>
    <main className="su-layout">
      <section className="su-universe">
        <SignupOrbit launched={step==='lobby'}/>
        <div className="su-intro">
          <small><i/>COREANALYTICS <span>/</span> {step==='lobby'?'LOBBY':'ONBOARDING'}</small>
          <h2>{progress<3?t('Your data universe','Semesta data Anda'):company}<em>.</em></h2>
          <p>{progress<3?t('Explore data, plan projects and work together in one place.','Jelajahi data, rencanakan proyek, dan bekerja bersama dalam satu ruang.'):account.name+' · '+role}</p>
        </div>
      </section>
      <form autoComplete="off" className="su-panel" onSubmit={submit} data-step={step} onChangeCapture={()=>{live?.clear();setError('')}} inert={live?.busy}>
        <ol className="su-progress" aria-label={t('Progress','Progres')}>
          {steps.map((label,i)=><li key={i} aria-current={current===i?'step':undefined} data-done={current>i}>
            <span>{i<current?<Check size={15}/>:i+1}</span>{label}
          </li>)}
        </ol>
        <div className="su-content" key={step}>
          <h1 ref={title} tabIndex={-1}>{headings[step][0]}<em>.</em></h1>
          <p className="su-sub">{headings[step][1]}</p>
          {step==='account'&&<>
            <div className="su-row"><label htmlFor="su-name">{t('Full name','Nama lengkap')}</label>
              {sample(()=>setAccount({name:'Rani Wijaya',email:'rani@example.com',password:'OrbitDemo26!',confirm:'OrbitDemo26!'}))}</div>
            <div className="su-input"><User/><input id="su-name" required maxLength={80} value={account.name} placeholder="Rani Wijaya" onChange={e=>setAccount({...account,name:e.target.value})}/></div>
            <label>{t('Work email','Email kerja')}<span className="su-input"><Mail/><input required type="email" maxLength={160} placeholder="rani@example.com" value={account.email} onChange={e=>setAccount({...account,email:e.target.value})}/></span></label>
            <div className="su-grid">
              {(['password','confirm'] as const).map(k=><label key={k}>{k==='password'?t('Password','Kata sandi'):t('Confirm password','Konfirmasi sandi')}
                <span className="su-input"><input type={showPassword?'text':'password'} minLength={8} maxLength={100} autoComplete="new-password" required
                  placeholder={k==='password'?t('8+ characters','Min. 8 karakter'):t('Repeat password','Ulangi sandi')}
                  value={account[k]} onChange={e=>setAccount({...account,[k]:e.target.value})}/>
                  {k==='password'&&<button type="button" aria-pressed={showPassword} aria-label={t('Show passwords','Tampilkan kata sandi')} onClick={()=>togglePassword(!showPassword)}>{showPassword?<EyeOff size={17}/>:<Eye size={17}/>}</button>}
                </span>
              </label>)}
            </div>
            <p className="su-note">{t('Use a test password. No account is saved and no email is sent.','Gunakan sandi contoh. Akun tidak disimpan dan email tidak dikirim.')}</p>
          </>}
          {step==='verify'&&<>
            <div className="su-example"><Mail/><div>{t('Simulated email code','Simulasi kode email')}<strong>{code}</strong></div>
              <button className="su-link" type="button" onClick={()=>{setPin('');setCode(otp());setError('')}}><RefreshCw size={14}/>{t('New code','Kode baru')}</button></div>
            <label>{t('Verification code','Kode verifikasi')}<input className="su-otp" value={pin} placeholder="000000" required maxLength={6} inputMode="numeric" onChange={e=>setPin(e.target.value.replace(/\D/g,''))}/></label>
            <button type="button" className="su-link" onClick={()=>{setError('');setPin(code)}}>{t('Fill sample code','Isi kode contoh')}</button>
          </>}
          {step==='path'&&options.map(({icon:Icon,path,label,text})=>
            <button type="button" key={path} className="su-choice" data-path={path} onClick={()=>{setJourney(path);go(path==='demo'?'review':path)}}>
              <span><Icon/></span><div><strong>{label}</strong><p>{text}</p></div><ChevronRight size={19}/>
            </button>)}
          {step==='create'&&<>
            {live&&<DomainPolicy {...live} t={t} run={(action,data)=>{setError('');return live.run(action,data)}}/>}
            <div className="su-row"><label className="su-upload">{brand(org.name||'CA')}<Upload size={14}/>{t('Add logo','Pilih logo')}
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{
                const file=e.target.files?.[0];if(!file)return;
                if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>2*1024*1024)return setError(t('Choose a PNG, JPEG or WebP up to 2 MB.','Pilih PNG, JPEG atau WebP maks. 2 MB.'));
                setImage(URL.createObjectURL(file)); e.target.value='';
              }}/></label>
              {image&&<button type="button" className="su-icon" aria-label={t('Remove logo','Hapus logo')} onClick={()=>setImage('')}><Trash2 size={15}/></button>}
              {sample(()=>setOrg(sampleOrg))}</div>
            <div className="su-grid">
              <label>{t('Organization name','Nama organisasi')}<input required maxLength={64} value={org.name} placeholder="Nusantara Vision" onChange={e=>setOrg({...org,name:e.target.value,slug:org.slug===slugify(org.name)?slugify(e.target.value):org.slug})}/></label>
              <label>{t('Organization ID','ID organisasi')}<input required maxLength={40} value={org.slug} placeholder="nusantara-vision" onChange={e=>setOrg({...org,slug:e.target.value.toLowerCase()})}/></label>
              {dropdown('industry',t('Industry','Industri'),['Healthcare','Finance','Technology','Retail','Education','Other'])}
              {dropdown('size',t('Team size','Ukuran tim'),['1–10','11–50','51–200','201–500','501–1000','1000+'])}
              {dropdown('country',t('Country','Negara'),Object.keys(regions))}
              {dropdown('zone',t('Time zone','Zona waktu'),[...Object.values(regions).map(r=>r[0]),'Asia/Makassar','Asia/Jayapura'])}
              {dropdown('currency',t('Currency','Mata uang'),Object.values(regions).map(r=>r[1]))}
              {dropdown('language',t('Default language','Bahasa utama'),['Bahasa Indonesia','English'])}
            </div>
            {org.slug&&<p className="su-note">{t('Address preview','Pratinjau alamat')} · {org.slug}.coreanalytics.id</p>}
          </>}
          {step==='join'&&<>
            <div className="su-toggle">{[false,true].map(mode=><button key={String(mode)} type="button" aria-pressed={request===mode} onClick={()=>{setRequest(mode);setJoin('');setError('')}}>{mode?t('Request access','Minta akses'):t('Invitation code','Kode undangan')}</button>)}</div>
            {live ? <p>{request?t('The owner must approve your request.','Pemilik organisasi perlu menyetujui permintaan Anda.'):t('Ask the owner for your one-time code.','Minta kode sekali pakai dari pemilik organisasi.')}</p> :
              <div className="su-example"><Ticket/><div>{t('Sample','Contoh')}<strong>{request?sampleOrg.slug:'ORBIT-26'}</strong></div></div>}
            <label>{request?t('Organization ID','ID organisasi'):t('Invitation code','Kode undangan')}<input required value={join} onChange={e=>setJoin(e.target.value)}/></label>
            {sample(()=>setJoin(request?sampleOrg.slug:'ORBIT-26'))}
          </>}
          {step==='requested'&&<div className="su-example"><Mail/><div>Nusantara Vision<strong>{t('Pending approval','Menunggu persetujuan')}</strong></div></div>}
          {step==='modules'&&<div className="su-grid su-modules">{modules.map(({name,icon:Icon,id,en:english},i)=>
            <button key={name} type="button" aria-pressed={selection.includes(i)} onClick={()=>{
              select(selection.includes(i)?selection.filter(n=>n!==i):[...selection,i]);setError('');
            }}><Icon size={20}/>{selection.includes(i)&&<Check size={16}/>}<strong>{name}</strong><p>{en?english:id}</p></button>)}</div>}
          {step==='team'&&<>
            <div className="su-row"><span>{t('Email and role','Email dan peran')}</span>
              {sample(()=>setInvites([{email:'finance@example.com',role:'Analyst'},{email:'director@example.com',role:'Executive'}]))}</div>
            {invites.map((person,i)=><div className="su-invite" key={i}>
              <input type="email" maxLength={160} aria-label={'Email '+(i+1)} value={person.email} placeholder={live?'team@'+domain:'team@example.com'} onChange={e=>setInvite(i,{email:e.target.value})}/>
              <select aria-label={t('Role','Peran')+' '+(i+1)} value={person.role} onChange={e=>setInvite(i,{role:e.target.value})}>{roles.map(r=><option key={r}>{r}</option>)}</select>
              <button className="su-icon" type="button" aria-label={t('Remove','Hapus')+' '+(i+1)} onClick={()=>{setInvites(invites.filter((_,j)=>i!==j));setError('')}}><Trash2 size={16}/></button>
            </div>)}
            <button type="button" className="su-link" onClick={()=>setInvites([...invites,sampleMember])}><Plus size={16}/>{t('Add member','Tambah anggota')}</button>
          </>}
          {step==='review'&&<>
            <div className="su-example">{brand(company)}<div><strong>{company}</strong>{account.name} · {role}</div></div>
            {created&&<div className="su-review">
              <div><button type="button" className="su-link" onClick={()=>go('create')}>{t('Edit','Ubah')}</button><b>{org.slug}.coreanalytics.id</b>
                <p>{org.industry} · {org.size} · {org.country}</p><p>{org.zone} · {org.currency} · {org.language}</p></div>
              <div><button type="button" className="su-link" onClick={()=>go('modules')}>{t('Edit','Ubah')}</button><b>{t('Modules','Modul')}</b><p>{picked.map(i=>modules[i].name).join(' · ')}</p></div>
              <div><button type="button" className="su-link" onClick={()=>go('team')}>{t('Edit','Ubah')}</button><b>{t('Invitations','Undangan')} ({team.length})</b>{team.map(i=><p key={i.email}>{i.email} · {i.role}</p>)}</div>
            </div>}
            {!created&&<p className="su-note">{picked.map(i=>modules[i].name).join(' · ')}</p>}
            {(!live||!created)&&<p className="su-note">{t('This preview creates no live accounts or invitations.','Simulasi ini tidak membuat akun aktif atau mengirim undangan.')}</p>}
          </>}
          {step==='lobby'&&<>
            <div className="su-row">{brand(company)}<strong>{company}</strong><span>{role}</span></div>
            <div className="su-grid su-lobby">{picked.map(i=>{
              const mod=modules[i];
              return <button key={i} type="button" aria-pressed={active===i} onClick={()=>setActive(i)}><mod.icon size={17}/>{mod.name}</button>;
            })}</div>
            <section className="su-metric" aria-live="polite">
              <div className="su-row"><b>{selected.name}</b><select aria-label={t('Quarter','Kuartal')} value={quarter} onChange={e=>setQuarter(Number(e.target.value))}>{[0,1,2].map(q=><option key={q} value={q}>Q{q+1} 2026</option>)}</select></div>
              <div className="su-row"><div><p>{selected.metric[en?0:1]}</p><strong>{selected.values[quarter]}</strong></div>
                <div className="su-bars">{selected.values.map((value,i)=><button key={i} type="button" aria-label={'Q'+(i+1)+' '+value} aria-pressed={quarter===i} onClick={()=>setQuarter(i)} style={{height:(parseFloat(value.replace(',',''))/parseFloat(selected.values[2].replace(',',''))*100)+'%'}}/>)}</div></div>
              <p>{t('Sample data only','Data simulasi')} · Q1 – Q3 2026</p>
            </section>
          </>}
          {(error||live?.error)&&<p role="alert" className="su-error">{error||live?.error}</p>}
          <div className="su-actions">
            {step!=='account'&&<button type="button" className="su-back" onClick={back}><ArrowLeft size={16}/>{live&&step==='path'?t('My organizations','Organisasi saya'):t('Back','Kembali')}</button>}
            {action[step]&&<button type="submit" className="ca-landing-btn ca-landing-btn--primary">{action[step]}{step==='review'?<Rocket size={17}/>:<ArrowRight size={17}/>}</button>}
            {step==='requested'&&<button type="button" className="su-link" onClick={()=>go('path')}>{t('Choose another path','Pilih jalur lain')}</button>}
            {step==='lobby'&&<button type="button" className="su-link" onClick={()=>go('path')}><RefreshCw size={15}/>{t('Try another path','Coba jalur lain')}</button>}
          </div>
          {step==='account'&&<div className="su-login">{t('Already have an account?','Sudah punya akun?')} <a href="/?core_view=login">{t('Log in','Masuk')} <ArrowUpRight size={14}/></a></div>}
        </div>
      </form>
    </main>
  </div>
}
