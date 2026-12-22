import {useEffect, useRef, useState} from 'react';
import {RefreshCw, ShieldCheck, UserPlus} from 'lucide-react';
import {coreConfirm,coreAlert} from '../components/coreDialog';
import {managementCsrfHeaders} from '../management/managementCsrf';

type Company={id:string;name:string;slug:string;members:number;seats:number};
type Action='create'|'grant'|'revoke';
type Person={id:string;name:string;email:string;companies:string[];revision:number;temporary:boolean;expired:boolean;
  history:{op:Action;changed_at:string;changed_by:string;note:string|null;company:string|null}[]};
type Props={companies:Company[];en:boolean;url:string;busy:(value:boolean)=>void;refresh:()=>void};
const matches=(value:string,q:string)=>value.toLowerCase().includes(q.trim().toLowerCase());

export default function InternalAdmins({companies,en,url,busy,refresh}:Props){
  const t=(id:string,eng:string)=>en?eng:id;
  const [people,setPeople]=useState<Person[]>([]);
  const [selected,setSelected]=useState('');
  const [creating,setCreating]=useState(false);
  const [loading,setLoading]=useState(true);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [query,setQuery]=useState('');
  const [reason,setReason]=useState('');
  const detail=useRef<HTMLElement>(null);
  const current=people.find(p=>p.id===selected);
  const visible=people.filter(p=>matches(p.name+' '+p.email,search));
  const active=(o:Company)=>!!current?.companies.includes(o.id);
  const orgs=companies.filter(o=>matches(o.name+' '+o.slug,query)).sort((a,b)=>Number(active(b))-Number(active(a)));
  const titles={create:t('Buat admin internal','Create internal admin'),grant:t('Beri akses','Grant access'),revoke:t('Cabut akses','Revoke access')};
  const errors:Record<string,string>={
    SEAT_QUOTA:t('Kuota pengguna PT penuh.','No seats available in this organization.'),
    EMAIL_TAKEN:t('Email sudah digunakan. Gunakan email khusus yang belum terdaftar.','Email in use. Use a dedicated, unregistered address.'),
    STALE:t('Akses berubah. Perbarui daftar sebelum mencoba lagi.','Access changed. Refresh before retrying.'),
    INVALID:t('Periksa data akun, PT dan alasan.','Check account, organization and reason.'),
    FORBIDDEN:t('Periksa hak akses SaaS Admin Anda.','Check your SaaS Admin permissions.'),
    AUTH_REQUIRED:t('Silakan masuk kembali.','Please sign in again.')
  };
  async function request(body?:Record<string,unknown>,signal?:AbortSignal){
    setLoading(true);setError('');setNotice('');
    if(body) busy(true);
    try{
      const response=await fetch(url+'?reviewers=1',{credentials:'include',cache:'no-store',signal,...(body?{
        method:'POST',headers:{'Content-Type':'application/json',...managementCsrfHeaders()},body:JSON.stringify(body)
      }:{})});
      const data=await response.json();
      if(signal?.aborted)return;
      if(!response.ok){
        if(response.status===401||response.status===403) setPeople([]);
        throw new Error(data.code);
      }
      const users:Person[]=data.people;
      setPeople(users);
      setSelected(id=>data.selected??(users.some(p=>p.id===id)?id:users[0]?.id??''));
      if(body){
        setReason('');setCreating(false);
        if(data.temporaryPassword){
          setSearch('');setQuery('');
          await coreAlert(body.email+'\n\n'+data.temporaryPassword+'\n\n'+t(
            'Sampaikan sandi ini secara pribadi. Berlaku 24 jam dan wajib diganti saat masuk. Pilih PT untuk memberi akses.',
            'Share privately. Valid for 24 hours. A password change is required at sign-in. Select organizations to grant access.'
          ),{title:t('Sandi sementara · ditampilkan sekali','Temporary password · shown once')});
          setNotice(t('Admin dibuat tanpa akses PT.','Admin created without organization access.'));
        }else{
          setNotice(t('Akses diperbarui. Admin perlu masuk kembali.','Access updated. The admin must sign in again.'));
        }
        refresh();
      }
    }catch(e){
      if(!signal?.aborted)setError(errors[(e as Error).message]??t('Perbarui daftar untuk memeriksa hasil.','Refresh the list to check the result.'));
    }finally{
      if(!signal?.aborted)setLoading(false);
      if(body)busy(false);
    }
  }
  useEffect(()=>{
    const abort=new AbortController();
    void request(undefined,abort.signal);
    return ()=>abort.abort();
  },[url]);
  function choose(person?:Person){
    setCreating(!person);setQuery('');setReason('');setError('');setNotice('');
    if(person)setSelected(person.id);
    if(innerWidth<=900) requestAnimationFrame(()=>detail.current?.scrollIntoView({block:'start'}));
  }
  async function toggle(org:Company){
    if(!current||loading||reason.trim().length<3)return;
    const action=active(org)?'revoke':'grant';
    const note=action==='grant'?t('Saya telah memeriksa identitas dan persetujuan PT. Admin dapat membaca dan mengubah data PT ini. Satu kursi akan digunakan.',
      'I verified identity and organization approval. This admin can read and edit organization data and will use one seat.'):
      t('Hak admin di PT ini akan dicabut. Izin PT lain tetap berlaku.','Revoke this organization only. Other grants are unchanged.');
    if(await coreConfirm(current.email+'\n'+org.name+' · '+org.slug+'\n\n'+note+' '+t('Semua sesi akun ini akan berakhir.','All sessions for this account will end.')+'\n\n'+reason.trim(),
      {title:titles[action],confirmLabel:titles[action]})){
      await request({action,person:current.id,company:org.id,revision:current.revision,reason:reason.trim(),confirmed:true});
    }
  }
  const note=<label>{t('Alasan atau referensi persetujuan','Reason or approval reference')}
    <input required minLength={3} maxLength={250} value={reason} placeholder={t('Mis. Tiket persetujuan IT-123','e.g. Approval ticket IT-123')}
      disabled={loading} onChange={e=>setReason(e.target.value)}/></label>;
  return <div className="sa-review">
    <div className="sa-row">
      <p>{t('Akun khusus lintas PT. Admin PT biasa tetap terikat pada satu organisasi.','Dedicated cross-organization accounts. Customer admins stay in one organization.')}</p>
      <button disabled={loading} onClick={()=>{void request();refresh()}}><RefreshCw size={15}/>{t('Perbarui daftar','Refresh list')}</button>
    </div>
    <div className="sa-review-grid">
      <div className="sa-box">
        <div className="sa-row"><b>{t('Admin internal','Internal admins')} · {people.length}</b>
          <button className="sa-save" disabled={loading||creating} onClick={()=>choose()}><UserPlus size={16}/>{titles.create}</button></div>
        <input type="search" aria-label={t('Cari admin','Search admins')} placeholder={t('Cari nama atau email','Search name or email')} value={search} onChange={e=>setSearch(e.target.value)}/>
        <div className="sa-review-list">
          {visible.map(p=><button key={p.id} aria-pressed={!creating&&p===current} disabled={loading} onClick={()=>choose(p)}>
            <span><strong>{p.name}</strong><small>{p.email}</small></span><b>{p.companies.length} PT</b></button>)}
          {!visible.length&&!loading&&<p>{people.length?t('Tidak ada hasil.','No matches.'):t('Belum ada admin internal.','No internal admins yet.')}</p>}
        </div>
      </div>
      <section ref={detail} className="sa-box">
        {error&&<p role="alert">{error}</p>}
        {notice&&<p role="status" className="sa-ok">{notice}</p>}
        {loading&&<p role="status">{t('Memproses…','Working…')}</p>}
        {creating?<form onSubmit={async e=>{
          e.preventDefault();
          const form=new FormData(e.currentTarget);
          const email=String(form.get('email')).trim();
          if(!loading&&await coreConfirm(email+'\n\n'+t('Saya sudah memverifikasi identitas petugas ini. Akun baru belum memiliki akses PT.',
            'I verified this staff member’s identity. This account starts with no organization access.'),{title:titles.create,confirmLabel:titles.create}))
            await request({action:'create',email,name:form.get('name'),reason:reason.trim(),confirmed:true});
        }}>
          <div><h3>{titles.create}</h3><p>{t('Gunakan email khusus yang belum terdaftar sebagai akun organisasi. Domain PT tidak diwajibkan.',
            'Use a dedicated email not yet registered for organization login. The PT domain rule does not apply.')}</p></div>
          <label>{t('Nama lengkap','Full name')}<input name="name" required maxLength={80} disabled={loading}/></label>
          <label>Email<input name="email" required type="email" maxLength={160} disabled={loading}/></label>
          {note}
          <div className="sa-row"><button type="button" disabled={loading} onClick={()=>{setCreating(false);setReason('');setError('')}}>{t('Batal','Cancel')}</button>
            <button className="sa-save" disabled={loading||reason.trim().length<3}>{titles.create}</button></div>
        </form>:current?<div>
          <div className="sa-row"><div><h3>{current.name}</h3><small>{current.email}</small></div>
            <strong className="sa-ok">{current.companies.length} PT {t('aktif','active')}</strong></div>
          {current.temporary&&<p className="sa-warn">{current.expired?t('Sandi kedaluwarsa. Gunakan Lupa sandi.','Password expired. Use Forgot password.'):t('Menunggu penggantian sandi pertama.','Waiting for first password change.')}</p>}
          <p>{t('Pemberian akses memerlukan persetujuan PT. Setiap perubahan mengakhiri sesi akun ini.',
            'Obtain organization approval before granting access. Changes end this account’s sessions.')}</p>
          {note}
          <input type="search" value={query} onChange={e=>setQuery(e.target.value)} aria-label={t('Cari PT','Search PT')} placeholder={t('Cari PT atau kode organisasi','Search organization or slug')}/>
          <div className="sa-review-list">
            {orgs.map(o=><div className="sa-row" key={o.id}>
              <span><strong>{o.name}</strong><small>{o.slug} · {o.members}/{o.seats} {t('kursi','seats')}</small></span>
              {active(o)&&<b className="sa-ok">✓ {t('Aktif','Active')}</b>}
              {!active(o)&&o.members>=o.seats?<em>{t('Kuota penuh','Full')}</em>:
                <button disabled={loading||reason.trim().length<3} className={active(o)?'sa-warn':'sa-save'} onClick={()=>toggle(o)}>
                  {active(o)?titles.revoke:titles.grant}</button>}
            </div>)}
            {!orgs.length&&<p>{t('Tidak ada PT yang cocok.','No matching organizations.')}</p>}
          </div>
          <details><summary>{t('Riwayat akses · 10 perubahan terakhir','Access history · last 10 changes')}</summary>
            {current.history.map((h,i)=><p key={i}><b>{titles[h.op]} · {companies.find(c=>c.id===h.company)?.name??current.name}</b><br/>
              {new Date(h.changed_at).toLocaleString(en?'en-GB':'id-ID',{timeZone:'Asia/Jakarta'})} WIB · {h.changed_by}<br/>{h.note}</p>)}
            {!current.history.length&&<p>{t('Belum ada perubahan.','No changes yet.')}</p>}
          </details>
        </div>:!loading&&<div className="sa-review-empty"><ShieldCheck size={38}/><h3>{t('Akses per organisasi','Organization access')}</h3>
          <p>{t('Buat akun khusus, lalu pilih PT yang boleh diakses. Tidak ada PT yang dipilih otomatis.',
            'Create a dedicated account, then choose its organizations. No access is granted automatically.')}</p></div>}
      </section>
    </div>
  </div>;
}
