import {dedicated,internal,nativeUrl,loginUrl} from './dedicated';
import { bindStudio, installOrganizationTransport } from "./organizationTransport";
import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { ArrowRight, Database, Eye, EyeOff, Globe2, LogOut, Mail, Plus, RefreshCw, X } from 'lucide-react';
import logo from '../../img/logohorizontal.png';
import {ThemeProvider} from '../theme/ThemeContext';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import OrganizationLobby from './OrganizationLobby';
import OrganizationPassword from './OrganizationPassword';
import SignupOrbit from './SignupOrbit';
import SignupPreview, { stars } from './SignupPreview';
import { coreAlert } from "../components/coreDialog";
import { invitationInfo, type InvitationInfo, encodeLogo, organizationApi, organizationError } from './organizationApi';
import type { Profile, Run } from './organizationApi';

type Mode = 'activate'|'password'|'loading'|'register'|'setup'|'home';
type Translate = (english:string, indonesian:string)=>string;

export default function OrganizationPortal({signup}:{signup:boolean}) {
  return <ThemeProvider><OrganizationSession signup={signup}/></ThemeProvider>;
}

function OrganizationSession({signup}:{signup:boolean}) {
  useLayoutEffect(installOrganizationTransport,[]);
  const [mode, setMode] = useState<Mode>('loading');
  const {language,setLanguage}=useSpotlightLanguage();
  const en=language==='en';
  const setEn=(english:boolean)=>setLanguage(english?'en':'id');
  const t:Translate = (english,indonesian)=>en?english:indonesian;
  const [profile,setProfile] = useState<Profile|null>(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [visible,setVisible] = useState(false);
  const [notice,setNotice] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const [code] = useState(()=>dedicated?null:new URLSearchParams(location.hash.slice(1)).get('invite'));
  const [invitation,setInvitation]=useState<InvitationInfo>();
  const register = mode==='register';
  const org = profile?.active;

  function show(next:Mode) {
    setError('');
    setNotice('');
    setVisible(false);
    setMode(next);
  }
  useEffect(()=>{
    window.scrollTo(0,0);
    title.current?.focus({preventScroll:true});
  },[mode]);
  useEffect(()=>{
    const restore = (event:PageTransitionEvent)=>{if (event.persisted) window.location.reload()};
    // Pasting an activation link into an existing Lobby only changes the fragment.
    // Reload so the active Studio, cached data and handlers cannot follow the link.
    const openInvite=()=>{if(location.hash.startsWith('#invite=')) location.reload()};
    window.addEventListener('hashchange',openInvite);
    window.addEventListener('pageshow',restore);
    return ()=>{
      window.removeEventListener('hashchange',openInvite);
      window.removeEventListener('pageshow',restore);
    };
  },[]);

  const run:Run = async (action, data={})=>{
    if (inFlight.current) return false;
    inFlight.current = true;
    const background = action==='session' && !!org?.studioState && !org.nativeStudio;
    if(!background) setBusy(true);
    setError('');
    if(!background) setNotice('');
    try {
      if(action==='create') data.logo = await encodeLogo(String(data.logo||''));
      const result = await organizationApi(action,{...data,actor:profile?.user.id});
      if(result?.temporaryCredential) {
        const {password,email}=result.temporaryCredential;
        delete result.temporaryCredential;
        await coreAlert(email+'\n\n'+password+'\n\n'+t(
          'Copy this password now and share it privately. It is shown once, expires in 24 hours and must be changed at first login.',
          'Salin sandi ini sekarang dan bagikan secara pribadi. Sandi hanya ditampilkan sekali, berlaku 24 jam dan wajib diganti saat pertama masuk.'
        ), {title:t('Temporary password','Sandi sementara')});
      }
      if (result && profile && result.user.id===profile.user.id && org && result.active?.slug===org.slug) {
        const previous = profile.issued.filter(i=>result.active?.invitations.some(j=>j.email===i.email)
          && !result.issued.some(j=>j.email===i.email));
        result.issued = [...result.issued,...previous];
      }
      if (!result && (action==='logout' || !signup || profile)) {
        window.location.replace('/?core_view=login&mode=manual');
        return true;
      }
      if (result && profile && result.user.id!==profile.user.id) {
        window.location.reload();
        return true;
      }
      if (!bindStudio(result?.active?.nativeStudio ? {
        slug:result.active.slug,actor:result.user.id,display:result.user.name,grants:Object.values(result.active.menu).flat()
      } : undefined)) return true;
      setProfile(result);
      if (!result) {
        show('register');
        return true;
      }
      if(!dedicated) window.history.replaceState(null,'','/?core_view=organization');
      const needsSetup = !dedicated && !result.bound && !result.organizations.length && !result.pending.length && mode!=='home';
      if(action==='domain-start'||action==='domain-verify'){
        if(action==='domain-verify') setNotice(t('Domain verified.','Domain terverifikasi.'));
        return true;
      }
      show(result.passwordChange ? 'password' : needsSetup ? 'setup' : 'home');
      if(action==='approve'||action==='invite') setNotice(t('Invitation sent. The recipient must activate it within 7 days.','Undangan terkirim. Penerima perlu mengaktifkan akun dalam 7 hari.'));
      if(action==='create-user') setNotice(t('User created.','Pengguna berhasil dibuat.'));
      if(action==='reject') setNotice(t('Request declined.','Permintaan ditolak.'));
      if(action==='create') setNotice(t('Organization saved.','Organisasi tersimpan.'));
      if(['save-group','member','delete-group','revoke'].includes(action)) setNotice(t('Changes saved.','Perubahan tersimpan.'));
      return true;
    } catch (err) {
      const code = err instanceof Error?err.message:'UNAVAILABLE';
      if(code==='SESSION') { window.location.replace(dedicated && internal ? nativeUrl : loginUrl); return false; }
      setError(code);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  useEffect(()=>{
    if(!code){void run('session');return;}
    window.history.replaceState(null,'','/?core_view=organization');
    show('activate');
    let disposed=false;
    invitationInfo(code).then(info=>{if(!disposed)setInvitation(info)})
      .catch(()=>{if(!disposed)setError('INVITE')});
    return ()=>{disposed=true};
  },[code]);
  useEffect(()=>{
    if(mode!=='home') return;
    const check = ()=>{ if(document.visibilityState==='visible') void run('session') };
    window.addEventListener('focus',check);
    const timer = window.setInterval(check,org?.studioState && !org.nativeStudio ? 3000 : 60000);
    return ()=>{ window.removeEventListener('focus',check);window.clearInterval(timer) };
  },[mode,profile]);
  if(mode==='password' || (dedicated && mode==='loading')) {
    return <OrganizationPassword user={profile?.user} en={en} setEn={setEn} run={run} busy={busy}
      error={error} clear={()=>setError('')}/>;
  }
  if(mode==='home' && profile && org) {
    return <OrganizationLobby key={[profile.user.id,org.slug,org.role,JSON.stringify(org.menu)].join('/')} profile={profile} org={org}
      t={t}
      run={run} busy={busy} error={organizationError(error,en)} notice={notice} clear={()=>{setError('');setNotice('')}}/>;
  }
  if(mode==='setup' && profile) {
    return <SignupPreview live={{profile,en,setEn,run,busy,error:organizationError(error,en),
      clear:()=>setError(''),close:()=>show('home')}}/>;
  }
  return <div className="ca-landing su-page org-entry" data-landing-page="true" data-theme="cosmic-black" lang={en?'en':'id'}>
    <div className="su-sky" aria-hidden="true"><i style={{boxShadow:stars}}/></div>
    <header className="su-top">
      <a href="/" aria-label="CoreAnalytics"><img src={logo} alt="CoreAnalytics"/></a>
      <div><span className="su-preview"><Database size={15}/>{dedicated?'PT Nitrasanata Dharma Tbk':t('Local database','Database lokal')}</span>
        <button className="su-link" onClick={()=>setEn(!en)}><Globe2 size={16}/>{en?'ID':'EN'}</button>
        <a className="su-exit" href="/" aria-label={t('Home','Beranda')}><X size={20}/></a>
      </div>
    </header>
    <main className="su-layout">
      <section className="su-universe">
        <SignupOrbit launched={!!org}/>
        <div className="su-intro">
          <small><i/>COREANALYTICS <span>/</span> {profile?'LOBBY':'ORGANIZATION'}</small>
          <h2>{org?.name||t('Your data universe','Semesta data Anda')}<em>.</em></h2>
          <p>{profile?profile.user.name+' · '+(org?.role||profile.user.email):t('Explore data, plan projects and work together in one place.','Jelajahi data, rencanakan proyek, dan bekerja bersama dalam satu ruang.')}</p>
        </div>
      </section>
      <section className="su-panel" data-step={mode} aria-busy={busy}>
        {profile && <div className="su-row org-toolbar">
          <span>{profile.user.email}</span>
          <button className="su-link" data-action="logout" disabled={busy} onClick={()=>run('logout')}><LogOut size={15}/>{t('Log out','Keluar')}</button>
        </div>}
        <div key={mode} className="su-content">
          <h1 ref={title} tabIndex={-1}>{mode==='loading'?'CoreAnalytics':mode==='activate'?t('Activate invitation','Aktifkan undangan'):profile?(profile.organizations.length?t('Choose an organization','Pilih organisasi'):t('My organizations','Organisasi saya')):
            t('Create your account','Buat akun Anda')}<em>.</em></h1>
          {mode==='loading' && (error?<button className="su-back" onClick={()=>run('session')}>{t('Retry','Coba lagi')}</button>:<p>{t('Checking session…','Memeriksa sesi…')}</p>)}
          {mode==='activate'&&invitation&&
            <form className="org-auth" onSubmit={e=>{
              e.preventDefault();
              const data=new FormData(e.currentTarget);
              const password=data.get('password');
              if(!invitation?.registered && data.get('confirm')!==password) return setError('MISMATCH');
              void run('activate',{
                code,email:invitation?.email,password,name:data.get('name')
              });
            }}>
              <p className="su-sub">{invitation.organization+' · '+invitation.role+' · '+invitation.email}</p>
              {mode==='activate'&&!invitation?.registered&&<label>{t('Full name','Nama lengkap')}<input name="name" autoComplete="name" required maxLength={80}/></label>}
              <label>{invitation?.registered?t('Existing account password','Sandi akun terdaftar'):t('New password','Sandi baru')}
                <input type="password" name="password" autoComplete={invitation?.registered?'current-password':'new-password'} required minLength={dedicated?12:8} maxLength={128}/></label>
              {!invitation?.registered&&<>
                <label>{t('Confirm password','Konfirmasi sandi')}<input type="password" name="confirm" autoComplete="new-password" required maxLength={128}/></label>
                <p className="su-note">{dedicated?t('At least 12 characters.','Minimal 12 karakter.'):organizationError('PASSWORD',en)}</p>
              </>}
              <button className="ca-landing-btn ca-landing-btn--primary" disabled={busy}>
                {t('Accept and sign in','Terima dan masuk')}<ArrowRight size={16}/>
              </button>
            </form>}
          {mode==='activate'&&<a className="su-link" href="/?core_view=login&mode=manual">{t('Back to login','Kembali ke login')}</a>}
          {register&&<>
            <p className="su-sub">{t('Your account will be saved in local Docker.','Akun Anda akan tersimpan di Docker lokal.')}</p>
            <form className="org-auth" onChange={()=>setError('')} onSubmit={e=>{
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              if(form.get('password')!==form.get('confirm')) return setError('MISMATCH');
              void run('register',{email:form.get('email'),password:form.get('password'),name:form.get('name')});
            }}>
              <label>{t('Full name','Nama lengkap')}<input name="name" autoComplete="name" required maxLength={80} placeholder="Rani Wijaya"/></label>
              <label>{t('Work email','Email kerja')}<span className="su-input"><Mail/><input name="email" autoComplete="username" type="email" required maxLength={160} placeholder="rani@example.com"/></span></label>
              <div className="su-grid">
                <label>{t('Password','Kata sandi')}<span className="su-input"><input name="password" required minLength={8} maxLength={128} type={visible?'text':'password'} autoComplete="new-password"/>
                  <button type="button" aria-pressed={visible} aria-label={t('Show password','Tampilkan sandi')} onClick={()=>setVisible(!visible)}>{visible?<EyeOff size={17}/>:<Eye size={17}/>}</button></span></label>
                <label>{t('Confirm password','Konfirmasi sandi')}<input name="confirm" type={visible?'text':'password'} required autoComplete="new-password" maxLength={128}/></label>
              </div>
              <p className="su-note">{organizationError('PASSWORD',en)}</p>
              <div className="su-actions"><button disabled={busy} className="ca-landing-btn ca-landing-btn--primary" type="submit">
                {busy?t('Please wait…','Mohon tunggu…'):t('Create account','Buat akun')}<ArrowRight size={16}/>
              </button></div>
            </form>
            <div className="su-login">{t('Already registered?','Sudah terdaftar?')} <a className="su-link" href="/?core_view=login&mode=manual">{t('Log in','Masuk')}</a></div>
            <a className="su-link" href="/?core_view=signup-demo">{t('Try with sample data','Coba dengan data simulasi')}</a>
          </>}
          {notice&&<p role="status">{notice}</p>}
          {mode==='home'&&profile&&<OrganizationHome key={org?.slug} profile={profile} t={t} run={run} busy={busy} setup={()=>show('setup')}/>}
          {error&&<p className="su-error" role="alert">{error==='MISMATCH'?t('Passwords do not match.','Konfirmasi sandi tidak sama.'):organizationError(error,en)}</p>}
        </div>
      </section>
    </main>
  </div>
}

function OrganizationHome({profile,t,run,busy,setup}:{profile:Profile;t:Translate;run:Run;busy:boolean;setup:()=>void}) {
  const {active:org,organizations,pending} = profile;

  return <>
    {organizations.length>0&&<div className="org-choices" aria-label={t('Organizations','Organisasi')}>
      {organizations.map(o=><button key={o.slug} data-org={o.slug} disabled={busy} type="button"
        onClick={()=>run('switch',{slug:o.slug})}>
        <span><strong>{o.name}</strong><small>{o.slug} · {o.role}</small></span><ArrowRight size={18}/>
      </button>)}
    </div>}
    <div className="su-row">
      {!profile.bound&&<button className="su-link" disabled={busy} data-action="setup" onClick={setup}><Plus size={16}/>{t('Create or join','Buat atau gabung')}</button>}
      <button className="su-link" disabled={busy} data-action="refresh" onClick={()=>run('session')}><RefreshCw size={14}/>{t('Refresh','Muat ulang')}</button>
    </div>
    {pending.map(slug=><p key={slug}>{slug} · {t('Pending owner approval','Menunggu persetujuan pemilik')}</p>)}
    {profile.bound&&!org&&!organizations.length&&<p>{t('Access inactive. Contact your administrator.','Akses tidak aktif. Hubungi administrator.')}</p>}
    {!profile.bound&&!org&&!organizations.length&&<p>{t('Create an organization, enter an invitation code, or request access.','Buat organisasi, gunakan kode undangan, atau minta akses.')}</p>}
  </>;
}
