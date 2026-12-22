import {useState} from 'react';
import {Globe2,ShieldCheck} from 'lucide-react';
import type {Profile,Run} from './organizationApi';
import './domain-policy.css';

type Translate = (en:string,id:string)=>string;

export function DomainPolicy({profile,t,busy,run}:{profile:Profile;t:Translate;busy:boolean;run:Run}){
  const {active,domainProof:proof}=profile;
  const [input,setInput]=useState(proof?.domain??'');
  const domain=active?input.trim().toLowerCase():profile.user.email.split('@')[1];
  const current=proof?.domain===domain?proof:undefined;
  const verified=current?.verified || active?.domains?.some(d=>d.name===domain && d.verified);
  return <section className="org-domains">
    <strong><Globe2 size={16}/>{t('Organization email domains','Domain email organisasi')}</strong>
    {active?<>
      {active.domains?.map(d=><div className="org-domain-line" key={d.name}>
        <b>@{d.name} {d.primary&&t('· Primary','· Utama')}</b>
        {d.verified?<span>✓ {t('Verified','Terverifikasi')}</span>:
          <button type="button" className="su-link" onClick={()=>setInput(d.name)}>{t('Existing · Verify DNS','Domain lama · Verifikasi DNS')}</button>}
      </div>)}
      <p>{t('Only addresses from listed domains are allowed. Membership still requires approval.',
        'Hanya alamat dari domain dalam daftar yang diizinkan. Keanggotaan tetap memerlukan persetujuan.')}</p>
      <label>{t('Verify a domain','Verifikasi domain')}
        <input value={input} onChange={e=>setInput(e.target.value)} placeholder="example.co.id" maxLength={240} autoComplete="off"/>
      </label>
    </>:<b>@{domain}</b>}
    {verified?<span role="status"><ShieldCheck size={16}/>{t('DNS verified','DNS terverifikasi')}</span>:<>
      {current?<div className="org-domain-record">
        <p>{t('Ask your DNS administrator to add this TXT record within 24 hours.','Minta admin DNS menambahkan catatan TXT ini dalam 24 jam.')}</p>
        <small>{t('Record name','Nama catatan')}</small><code>_coreanalytics.{domain}</code>
        <small>{t('Value','Nilai')}</small><code>{current.token}</code>
        <p>{t('Verification checks the public TXT record via Google Public DNS.','Verifikasi memeriksa catatan TXT publik melalui Google Public DNS.')}</p>
      </div>:<p>{t('Prove control of the domain with a DNS TXT record.','Buktikan kepemilikan domain dengan catatan DNS TXT.')}</p>}
      <button type="button" data-action={current?'domain-verify':'domain-start'} className="su-back"
        disabled={busy||!domain} onClick={()=>run(current?'domain-verify':'domain-start',{domain,slug:active?.slug})}>
        {current?t('Verify DNS','Verifikasi DNS'):t('Get TXT record','Buat kode TXT')}
      </button>
    </>}
  </section>;
}

export function WorkEmail({domains,t}:{domains:NonNullable<Profile['active']>['domains'];t:Translate}){
  const [local,setLocal]=useState('');
  const [selected,setSelected]=useState('');
  const domain=selected||domains?.[0]?.name||'';
  const [invalid,setInvalid]=useState(false);
  return <div className="ol-address">
    <label htmlFor="ol-user-email">{t('Work email','Email kerja')}</label>
    <div>
      <input id="ol-user-email" name="email" placeholder="dina" required maxLength={160}
        autoComplete="off" value={local} aria-invalid={invalid}
        onChange={event=>{
          const value=event.target.value.trim();
          const parts=value.split('@');
          const match=parts.length===2 && domains?.find(d=>d.name===parts[1].toLowerCase());
          if(match) setSelected(match.name);
          setLocal(match?parts[0]:value);
          const error=!match && parts.length>1 || /[\s,;<>]/.test(value);
          event.target.setCustomValidity(error?t('Use a listed domain.','Gunakan domain yang terdaftar.'):'');
          setInvalid(error);
        }}/>
      {domains && domains.length>1?<select aria-label={t('Email domain','Domain email')} value={domain} onChange={e=>setSelected(e.target.value)}>
        {domains.map(d=><option key={d.name} value={d.name}>@{d.name}</option>)}
      </select>:<b>@{domain}</b>}
      <input type="hidden" name="emailDomain" value={domain}/>
    </div>
    {invalid&&<small role="alert">{t('Enter the username only or use a listed domain.','Masukkan nama sebelum @ atau gunakan domain yang terdaftar.')}</small>}
  </div>;
}
