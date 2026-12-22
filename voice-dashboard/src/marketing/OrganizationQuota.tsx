import {useEffect,useState} from 'react';
import {Bell,Database,Users} from 'lucide-react';
import type {Quota} from './organizationApi';

type Translate = (en:string,id:string)=>string;
const GiB=1024**3;
export function useOrganizationQuota(initial:Quota|undefined,actor:string,slug:string) {
  const [live,setLive]=useState<{initial:Quota;quota:Quota}|null>(null);
  useEffect(()=>{
    if(!initial) return;
    const controller=new AbortController();
    let pending=false;
    async function refresh(){
      if(!initial||pending||document.hidden) return;
      pending=true;
      try{
        const reply=await fetch('/voice-api/api/local-org/quota',{method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json','X-Core-Organization':'local'},signal:controller.signal,body:JSON.stringify({actor,slug})});
        const result=reply.ok?(await reply.json()).quota:null;
        if(!controller.signal.aborted) setLive({initial,quota:result});
      }catch{ /* Keep the last known reading until the next poll. */ }
      finally{pending=false;}
    }
    const timer=setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[initial,actor,slug]);
  return initial && live?.initial===initial?live.quota:initial;
}

const ratios=(q:Quota)=>[q.members/q.seats,q.bytes==null?0:q.bytes/GiB/q.gib];
export function QuotaBell({q,t,open}:{q:Quota;t:Translate;open:()=>void}){
  const max=Math.max(...ratios(q));
  const count=ratios(q).filter(v=>v>=.8).length+(q.blockedJobs?1:0);
  const label=max>=1?t('Quota reached','Kuota penuh'):max>=.8?t('Near quota','Kuota menipis'):
    q.blockedJobs?t('Job blocked','Pekerjaan ditolak'):t('Quotas','Kuota');
  return <button type="button" className="studio-header-button org-quota-bell" onClick={open} data-level={max>=1?'full':count?'warn':'ok'}>
    <Bell size={15}/><span aria-live="polite">{label}{max>=.8?' · '+Math.floor(max*100)+'%':''}</span>{count>0&&<b>{count}</b>}
  </button>;
}

export function QuotaDetails({q,t}:{q:Quota;t:Translate}){
  const levels=ratios(q);
  const storage=q.bytes==null?t('Not measured yet','Belum terukur'):q.bytes<GiB?
    Number((q.bytes/1024**2).toFixed(1))+' MiB':Number((q.bytes/GiB).toFixed(2))+' GiB';
  return <section className="org-quota-box">
    <strong>{t('Plan','Paket')} · {q.plan}</strong>
    {levels.map((v,i)=><div className="org-quota-meter" key={i} data-level={v>=1?'full':v>=.8?'warn':'ok'}>
      {i?<Database size={16}/>:<Users size={16}/>}<span>{i?t('Studio storage','Penyimpanan Studio'):t('Enabled members','Anggota aktif')}</span>
      <b>{i?storage+' / '+q.gib+' GiB':q.members+' / '+q.seats}{i&&q.bytes==null?'':' · '+Math.floor(v*100)+'%'}</b>
      <span aria-hidden><i style={{width:Math.min(100,100*v)+'%'}}/></span>
      {v>=.8&&<strong role="status">{v<1?t('Approaching the limit. Contact your platform admin.','Mendekati batas. Hubungi admin platform.'):
        i?t('Storage full. New data cannot be published.','Storage penuh. Data baru tidak dapat diterbitkan.'):
        t('No seats left. Disable an unused account or request more seats.','Kuota penuh. Nonaktifkan anggota yang tidak aktif atau minta penambahan kuota.')}</strong>}
    </div>)}
    {q.blockedJobs>0&&<p role="status">{q.blockedJobs} {t('jobs rejected due to storage in the last 24 hours.','pekerjaan ditolak karena kuota storage dalam 24 jam terakhir.')}</p>}
    <small>{t('Storage includes PostgreSQL, Parquet and audit. Alerts start at 80%.','Storage mencakup PostgreSQL, Parquet dan audit. Peringatan mulai 80%.')}
      {q.measuredAt&&q.bytes!=null?' · '+new Date(q.measuredAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB':''}</small>
  </section>;
}
