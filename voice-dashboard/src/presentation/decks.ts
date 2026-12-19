export const enabled = import.meta.env.VITE_STUDIO_PRESENTATION_DESIGNER === 'YES_LOCAL_ONLY';
export type DeckRef = {id:string;name:string;version:number};
export type Entry = DeckRef & {count:number;updated:string};
export type Box = {x:number;y:number;w:number;h:number};
export type ChartView = 'original'|'summary'|'trend'|'ranking'|'branches';
export type Item = Box & (
  {kind:'text';text:string;color:string;bold:boolean;align:'left'|'center'|'right';size:number} |
  {kind:'image';src:string} | {kind:'chart';chartId:string;view?:ChartView}
);
export type Slide = {name:string;items:Item[]};
export type Deck = DeckRef & {slides:Slide[];filters?:import('./filters').Filters};
export const blank = (n:number):Slide => ({name:'Slide '+n,items:[]});
export const heading = (text:string):Extract<Item,{kind:'text'}> => ({kind:'text',x:64,y:58,w:1152,h:92,text,size:54,bold:true,align:'left',color:'#f4f9ff'});
export const newDeck = (name='Presentasi baru'):Deck => ({
  id:'',name,version:0,slides:[{name:'Pembuka',items:[{...heading(name),y:264,h:188}]}],
});
export const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,Math.round(n)));
export function fit(item:Item,box:Partial<Box>):Item {
  const chart=item.kind==='chart';
  const x=clamp(box.x??item.x,0,1280-item.w), y=clamp(box.y??item.y,0,720-item.h);
  return {...item,x,y,w:clamp(box.w??item.w,chart?320:80,1280-x),h:clamp(box.h??item.h,chart?280:40,720-y)};
}

const base='/voice-api/api/enterprise-architecture/presentations';
async function request<T>(path:string,method='GET',body?:object,signal?:AbortSignal):Promise<T>{
  const csrf=document.cookie.split('; ').find(s=>s.startsWith('core_csrf='))?.slice(10)??'';
  const response=await fetch(base+path,{method,credentials:'same-origin',cache:'no-store',signal,
    headers:body?{'Content-Type':'application/json','X-CSRF-Token':decodeURIComponent(csrf)}:{},
    body:body?JSON.stringify(body):undefined});
  const result=await response.json().catch(()=>null);
  if(!response.ok||!result?.success)throw new Error(
    response.status===409?'Versi ini sudah berubah. Buka kembali versi terbaru dari daftar presentasi.':
    response.status===403?'Akses Designer diperlukan. Periksa izin dan sesi Anda.':
    response.status===404?'Presentasi tidak tersedia untuk akun ini.':
    response.status===413?'Materi melebihi 5 MB. Kurangi ukuran atau jumlah gambar.':
    response.status===400?'Periksa nama slide, ukuran gambar, dan isi materi.':'Layanan presentasi belum tersedia.');
  return result.data;
}
export const listDecks=(signal:AbortSignal)=>request<Entry[]>('','GET',undefined,signal);
export function loadDeck(ref:DeckRef,signal:AbortSignal,meeting?:string){
  const params=new URLSearchParams({version:String(ref.version)});
  if(meeting)params.set('meeting',meeting);
  return request<Deck>('/'+encodeURIComponent(ref.id)+'?'+params,'GET',undefined,signal);
}
export function saveDeck({id,version,name,slides,filters}:Deck){
  const body={version,name:name.trim(),slides,filters};
  if(!body.name||slides.some(s=>!s.name.trim()))throw Error('Lengkapi nama presentasi dan setiap slide.');
  if(new Blob([JSON.stringify(body)]).size>5*1024*1024)throw Error('Materi melebihi 5 MB. Kurangi jumlah gambar.');
  return request<DeckRef>(id?'/'+id:'',id?'PUT':'POST',body);
}
export async function readImage(file:File):Promise<Item>{
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>8*1024*1024)
    throw Error('Pilih gambar JPG, PNG, atau WebP hingga 8 MB.');
  const bitmap=await createImageBitmap(file);
  try{
    const canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d')!;
    for(let size=1600;size>=300;size=Math.floor(size*.75)){
      const ratio=Math.min(1,size/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*ratio));
      canvas.height=Math.max(1,Math.round(bitmap.height*ratio));
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const src=canvas.toDataURL('image/png');
      if(src.length<=1500000)return {kind:'image',src,x:64,y:172,w:640,h:456};
    }
    throw Error('Gambar terlalu besar.');
  } finally {bitmap.close();}
}
