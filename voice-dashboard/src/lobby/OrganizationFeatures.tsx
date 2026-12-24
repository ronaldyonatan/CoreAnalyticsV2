import {useState} from 'react';
import {coreConfirm} from '../components/coreDialog';
import {tenantHeaders,tenantRoot} from '../marketing/dedicated';

export type Features={revision:number;available:string[];enabled:string[]};
export default function OrganizationFeatures({features,slug,name,en}:{features:Features;slug:string;name:string;en:boolean}){
  const [saved,setSaved]=useState(features);
  const [chosen,setChosen]=useState(features.enabled);
  const [status,setStatus]=useState<'idle'|'saving'|'saved'|'error'|'stale'>('idle');
  const changed=saved.available.some(item=>saved.enabled.includes(item)!==chosen.includes(item));
  const t=(a:string,b:string)=>en?a:b;
  async function apply(){
    if(!await coreConfirm(t('Update the features available to ','Perbarui fitur untuk ')+name+'? '+
      t('Disabling a feature suspends existing grants. Re-enabling restores them.',
        'Fitur yang ditutup menangguhkan akses grup. Akses lama berlaku lagi saat fitur dibuka.')))return;
    setStatus('saving');
    try {
      const response=await fetch(tenantRoot+'registry/'+encodeURIComponent(slug)+'/features',{
        method:'PUT',credentials:'same-origin',redirect:'error',cache:'no-store',
        headers:{...tenantHeaders,'X-Core-Scope':'internal','Content-Type':'application/json'},
        body:JSON.stringify({revision:saved.revision,enabled:chosen})
      });
      if(response.status===409){setStatus('stale');return}
      if(!response.ok)throw Error();
      const result:Features=await response.json();
      setSaved(result);setChosen(result.enabled);setStatus('saved');
    }catch{setStatus('error')}
  }
  return <section className="sa-box sa-features">
    <div className="sa-row"><h3>{t('Organization features','Fitur organisasi')}</h3><small>{chosen.length} / {saved.available.length}</small></div>
    <p>{t('PT admins can only delegate enabled features they hold. Group membership stays unchanged.',
      'Admin PT hanya bisa membagikan fitur aktif yang ia miliki. Keanggotaan grup tetap sama.')}</p>
    <fieldset disabled={status==='saving'||status==='stale'}>
      {saved.available.map(item=><label key={item}><input type="checkbox" checked={chosen.includes(item)}
        onChange={e=>{setChosen(e.target.checked?[...chosen,item]:chosen.filter(v=>v!==item));setStatus('idle')}}/>{item}</label>)}
    </fieldset>
    <p>{t('External Guests allows invitations beyond @jec.co.id. Requires Enterprise Architecture and Email Invitations.',
      'External Guests mengizinkan undangan di luar @jec.co.id. Perlu Enterprise Architecture dan Email Invitations.')}</p>
    <div className="sa-row">
      <button type="button" disabled={!changed||status==='saving'||status==='stale'} onClick={apply}>{t('Save features','Simpan fitur')}</button>
      <span role="status">{status==='saved'?t('Saved','Tersimpan'):status==='stale'?t('Changed elsewhere. Refresh first.','Ada perubahan lain. Muat ulang dahulu.'):
        status==='error'?t('Could not save. Refresh to check.','Gagal menyimpan. Muat ulang untuk memeriksa.'):''}</span>
    </div>
  </section>;
}
