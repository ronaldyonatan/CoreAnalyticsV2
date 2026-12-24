import {useState} from 'react';
import {createPortal} from 'react-dom';
import {ArrowRight, Eye, EyeOff, Globe2, LockKeyhole, LogOut, ShieldCheck} from 'lucide-react';
import UniverseScene from '../UniverseScene';
import {LoginIdleCore} from '../LoginPortal';
import ThemeSwitcher from '../components/ThemeSwitcher';
import logo from '../../img/logohorizontal.png';
import {dedicated} from './dedicated';
import {organizationError, type Member, type Run} from './organizationApi';
import './organization-password.css';

type Props = {
  user?: Member;
  busy: boolean;
  error: string;
  clear: () => void;
  run: Run;
  en: boolean;
  setEn: (en:boolean) => void;
};

export default function OrganizationPassword({user,busy,error,clear,run,en,setEn}:Props) {
  const [shown,setShown]=useState({password:false,confirm:false});
  const [invalid,setInvalid]=useState('');
  const t=(english:string,indonesian:string)=>en?english:indonesian;
  const minimum=dedicated?12:8;
  const hint=dedicated?t('Use 12–128 characters.','Gunakan 12–128 karakter.'):organizationError('PASSWORD',en);
  const message=invalid==='short'?hint:invalid==='mismatch'
    ? t('Passwords do not match.','Konfirmasi sandi tidak sama.'):organizationError(error,en);
  return createPortal(<UniverseScene>
    <div className="org-password-page" lang={en?'en':'id'} data-step={user?'password':'loading'}>
      <header>
        <img src={logo} alt="CoreAnalytics"/>
        <nav>
          <button type="button" onClick={()=>setEn(!en)} aria-label={t('Bahasa Indonesia','English')}>
            <Globe2 size={16}/>{en?'ID':'EN'}
          </button>
          <ThemeSwitcher compact align="right" menuZIndex={12000}/>
          {user&&<button type="button" data-action="logout" disabled={busy} onClick={()=>run('logout')}>
            <LogOut size={16}/>{t('Sign out','Keluar')}
          </button>}
        </nav>
      </header>
      {!user?<div role="status" className="org-password-wait">
        {error?<><p>{message}</p><button type="button" onClick={()=>run('session')}>{t('Retry','Coba lagi')}</button></>:t('Checking session…','Memeriksa sesi…')}
      </div>:<main>
        <section aria-labelledby="org-password-title">
          <div className="org-password-tab"><ShieldCheck size={17}/>{t('Account security','Keamanan akun')}</div>
          <div className="org-password-body">
            <h1 id="org-password-title">{t('Set your password','Buat sandi baru')}<span>.</span></h1>
            <p>{t('Replace your temporary password to enter the Lobby.','Ganti sandi sementara untuk masuk ke Lobby.')}</p>
            <div className="org-password-identity">
              <strong>{dedicated?'PT Nitrasanata Dharma Tbk':user.name}</strong>
              <span>{user.email}</span>
            </div>
            <form className="org-auth" aria-busy={busy} noValidate
              onChange={()=>{setInvalid('');clear()}}
              onSubmit={e=>{
                e.preventDefault();
                const data=new FormData(e.currentTarget);
                const password=String(data.get('password')||'');
                if(password.length<minimum || password.length>128) {
                  setInvalid('short');
                  e.currentTarget.querySelector<HTMLInputElement>('[name=password]')?.focus();
                } else if(password!==data.get('confirm')){
                  setInvalid('mismatch');
                  e.currentTarget.querySelector<HTMLInputElement>('[name=confirm]')?.focus();
                } else {
                  setShown({password:false,confirm:false});
                  void run('set-password',{password});
                }
              }}>
              {(['password','confirm'] as const).map(key=>{
                const label=key==='password'?t('New password','Sandi baru'):t('Confirm password','Konfirmasi sandi');
                return <div className="org-password-field" key={key}>
                  <label htmlFor={'org-'+key}>{label}</label>
                  <div>
                    <LockKeyhole size={16}/>
                    <input id={'org-'+key} name={key} type={shown[key]?'text':'password'} required
                      autoComplete="new-password" minLength={minimum} maxLength={128} disabled={busy}
                      aria-describedby="org-password-hint org-password-error"/>
                    <button type="button" aria-label={t('Show','Tampilkan')+' '+label.toLowerCase()}
                      aria-pressed={shown[key]} onClick={()=>setShown({...shown,[key]:!shown[key]})}>
                      {shown[key]?<EyeOff size={17}/>:<Eye size={17}/>}
                    </button>
                  </div>
                  {key==='password'&&<small id="org-password-hint">{hint}</small>}
                </div>;
              })}
              <div id="org-password-error" role="alert">{message}</div>
              <button className="org-password-save" type="submit" disabled={busy}>
                {busy?t('Saving…','Menyimpan…'):t('Save and sign in','Simpan dan masuk')}<ArrowRight size={17}/>
              </button>
            </form>
          </div>
        </section>
        <aside aria-hidden="true">
          <div><LoginIdleCore motionRate={.75}/></div>
          <strong>CORE ANALYTICS</strong>
          <span>{t('Secure access','Akses aman')}</span>
        </aside>
      </main>}
    </div>
  </UniverseScene>,document.body);
}
