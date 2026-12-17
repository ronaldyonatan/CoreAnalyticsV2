import {useEffect,useId,useState} from 'react';
import {managementCsrfHeaders} from './managementCsrf';
import '../dataStudio/ownership-picker.css';
import cosmicAvatars from '../assets/cosmic-avatars.png';

type Appearance={color:string;image:string|null};
const fallback='#526a84';
const avatarCollection = ['Nova', 'Orion', 'Cosmo', 'Saturn', 'Luna', 'Sol', 'Astra', 'Nebula', 'Mars', 'Terra', 'Neptune', 'Meteor', 'Vega', 'Aurora', 'Galaxy', 'Astro'].map((name,index)=>({name,index}));
export default function UserAvatarEditor({userId,variant='standard',userName=''}:{userId:string;variant?:'standard'|'account';userName?:string}) {
  const fileId=useId();
  const [appearance,setAppearance]=useState<Appearance>({color:fallback,image:null});
  const [selectedAvatar,setSelectedAvatar]=useState<string|null>(null);
  const [busy,setBusy]=useState(false); const [ready,setReady]=useState(false); const [message,setMessage]=useState('');
  useEffect(()=>{const controller=new AbortController();setReady(false);setMessage('');
    void fetch(`/voice-api/api/user-appearance/${encodeURIComponent(userId)}`,{credentials:'include',cache:'no-store',signal:controller.signal}).then(async r=>{const data=await r.json();if(!r.ok||!data.success)throw Error();if(!controller.signal.aborted){setAppearance(data.data || {color:fallback,image:null});setReady(true);}}).catch(()=>{if(!controller.signal.aborted)setMessage('Avatar belum dapat dimuat.');});
    return ()=>controller.abort();
  },[userId]);
  async function upload(file?:File) {
    if (!file) return;
    if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size>5*1024*1024) {setMessage('Pilih PNG, JPG, atau WebP maksimal 5 MB.');return;}
    const url=URL.createObjectURL(file);const image=new Image();
    try {image.src=url;await image.decode();const canvas=document.createElement('canvas');canvas.width=192;canvas.height=192;const ctx=canvas.getContext('2d');if(!ctx)throw Error();const size=Math.min(image.width,image.height);ctx.drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,192,192);const encoded=canvas.toDataURL('image/png').split(',')[1];if(encoded.length>350000)throw Error();setAppearance(old=>({...old,image:encoded}));setSelectedAvatar(null);setMessage('');}
    catch {setMessage('Gambar tidak dapat dibaca.');} finally {URL.revokeObjectURL(url);}
  }
  async function selectAvatar(avatar:typeof avatarCollection[number]) {
    try {const image=new Image();image.src=cosmicAvatars;await image.decode();const canvas=document.createElement('canvas');canvas.width=192;canvas.height=192;const ctx=canvas.getContext('2d');if(!ctx)throw Error();const cellWidth=image.naturalWidth/4,cellHeight=image.naturalHeight/4;ctx.drawImage(image,(avatar.index%4)*cellWidth,Math.floor(avatar.index/4)*cellHeight,cellWidth,cellHeight,0,0,192,192);setAppearance(old=>({...old,image:canvas.toDataURL('image/png').split(',')[1]}));setSelectedAvatar(avatar.name);setMessage('');}
    catch {setMessage('Avatar belum dapat dipilih.');}
  }
  async function save() {setBusy(true);setMessage('');try {const r=await fetch(`/voice-api/api/user-appearance/${encodeURIComponent(userId)}`,{method:'PATCH',credentials:'include',headers:{...managementCsrfHeaders(),'Content-Type':'application/json'},body:JSON.stringify(appearance)});const result=await r.json();if(!r.ok||!result.success)throw Error();window.dispatchEvent(new CustomEvent('coreanalytics:avatar-changed',{detail:userId}));try{localStorage.setItem('coreanalytics-avatar-updated',JSON.stringify({id:userId,at:Date.now()}));}catch{}setMessage('Avatar tersimpan.');}catch{setMessage('Avatar belum dapat disimpan.');}finally{setBusy(false);}}
  if (variant==='account') return <section className="account-avatar-card" aria-label="Avatar user">
    <div className="account-avatar-preview-column"><div className="account-avatar-preview" style={{backgroundColor:appearance.color}}>{appearance.image ? <img src={`data:image/png;base64,${appearance.image}`} alt="Pratinjau avatar"/> : <span>{userName.trim().split(/\s+/).slice(0,2).map(part=>part[0]?.toUpperCase()).join('') || 'U'}</span>}</div><span>Pratinjau avatar</span></div>
    <div className="account-avatar-controls"><div><strong>Foto profil</strong><p>Gunakan foto agar lebih mudah dikenali.</p></div>
      <div className="account-avatar-photo-actions"><input id={fileId} className="account-avatar-file" type="file" aria-label="Foto avatar" accept="image/png,image/jpeg,image/webp" disabled={!ready||busy} onChange={e=>{void upload(e.target.files?.[0]);e.target.value='';}}/><label htmlFor={fileId} className={`account-avatar-upload${!ready||busy?' is-disabled':''}`}>＋ {appearance.image ? 'Unggah foto' : 'Pilih foto'}</label>{appearance.image && <button type="button" className="account-avatar-remove" disabled={busy} onClick={()=>{setAppearance(old=>({...old,image:null}));setSelectedAvatar(null);}}>Gunakan inisial</button>}</div>
      <small>PNG, JPG, atau WebP · maks. 5 MB</small>
      <div className="account-avatar-collection"><strong>Koleksi kosmik</strong><p>Pilih karakter favorit Anda · 16 avatar tersedia</p><div className="account-avatar-options" role="group" aria-label="Koleksi avatar">{avatarCollection.map(avatar=><button type="button" key={avatar.name} disabled={!ready||busy} aria-label={`Pilih avatar ${avatar.name}`} title={avatar.name} aria-pressed={selectedAvatar===avatar.name} onClick={()=>void selectAvatar(avatar)}><span className="account-avatar-option-image" style={{backgroundImage:`url(${cosmicAvatars})`,backgroundPosition:`${(avatar.index%4)*100/3}% ${Math.floor(avatar.index/4)*100/3}%`}}/><span className="account-avatar-option-name">{avatar.name}</span></button>)}</div></div>
      <div className="account-avatar-color-row"><div><strong>Warna default</strong><p>Digunakan jika Anda memilih inisial.</p></div><label className="account-avatar-color" title="Pilih warna default"><span style={{backgroundColor:appearance.color}}/><input type="color" aria-label="Warna avatar" value={appearance.color} disabled={!ready||busy} onChange={e=>setAppearance(old=>({...old,color:e.target.value}))}/></label></div>
      <div className="account-avatar-footer"><div role="status" aria-live="polite">{message}</div><button type="button" className="account-avatar-save" disabled={!ready||busy} onClick={()=>void save()}>{busy?'Menyimpan…':'Simpan perubahan'}</button></div>
    </div>
  </section>;
  return <section className="user-avatar-editor" aria-label="Avatar user"><strong>Avatar user</strong><div className="user-avatar-editor-body"><span className="user-avatar-editor-preview" style={{backgroundColor:appearance.color}}>{appearance.image ? <img src={`data:image/png;base64,${appearance.image}`} alt="Pratinjau avatar"/> : <span>U</span>}</span><div><label>Warna default <input type="color" aria-label="Warna avatar" value={appearance.color} disabled={!ready||busy} onChange={e=>setAppearance(old=>({...old,color:e.target.value}))}/></label><label>Foto avatar <input type="file" accept="image/png,image/jpeg,image/webp" disabled={!ready||busy} onChange={e=>{void upload(e.target.files?.[0]);e.target.value='';}}/></label>{appearance.image && <button type="button" disabled={busy} onClick={()=>setAppearance(old=>({...old,image:null}))}>Hapus foto</button>}<button type="button" disabled={!ready||busy} onClick={()=>void save()}>Simpan avatar</button></div></div><small>Foto ditampilkan jika tersedia; jika tidak, warna default digunakan.</small>{message && <p role="status">{message}</p>}</section>;
}
