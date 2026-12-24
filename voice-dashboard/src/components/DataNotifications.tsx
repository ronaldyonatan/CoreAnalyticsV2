import { coreConfirm } from './coreDialog';
import {useEffect, useEffectEvent, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {ArrowUpRight, Bell, Check, CheckCheck, CircleCheck, Clock, ListFilter, AlertTriangle, OctagonAlert, Database, RefreshCw, Send, ShieldCheck, X} from 'lucide-react';
import {useTheme} from '../theme/ThemeContext';
import {studioRoutes} from '../menuAccess';
import {managementCsrfHeaders} from '../management/managementCsrf';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import './data-notifications.css';

type Item={key:string;datasetId:string;name:string;category:'health'|'forensics';kind:string;time:string;read?:boolean;demo?:boolean;resolvedAt?:string};
export type AlertTarget={module:'datasets'|'forensics';datasetId:string};
type Props={settings?:boolean;authorizedRoutes?:string[];onOpen?:(target:AlertTarget)=>void};
type State='ok'|'wait'|'review'|'fail';
type Summary={state:State;count:number;unavailable:boolean;rows:{
  topic:Item['category'];state:State;count:number;total:number;complete:number;
}[]};
type Inbox={items:Item[];resolved?:Item[];admin:boolean;card:Summary;asOf:number;telegram:{
  bot?:string;verified?:boolean;suffix?:string;health?:boolean;forensics?:boolean;sent?:string;error?:string;pending?:boolean;
  daily?:boolean;dailyAttempt?:string;dailyOk?:boolean;dailyNext?:string;overdue?:boolean;testAt?:string;testOk?:boolean;
  testError?:string;dailyError?:string;
  recoverySent?:string;recoveryError?:string;
}};
const deliveryErrors:Record<string,[string,string]>={
  DNS:['Server gagal menemukan alamat Telegram. Periksa DNS.','The server could not resolve Telegram. Check DNS.'],
  TLS:['Server gagal memverifikasi koneksi aman ke Telegram.','The secure connection to Telegram failed.'],
  NETWORK:['Koneksi ke Telegram terputus. Periksa chat sebelum mencoba lagi.','Telegram connection lost. Check your chat before retrying.'],
  TIMEOUT:['Telegram tidak merespons tepat waktu. Periksa chat sebelum mencoba lagi.','Telegram timed out. Check your chat before retrying.'],
  TOKEN:['Telegram menolak token bot. Hubungi pengelola bot.','Telegram rejected the bot token. Contact the bot administrator.'],
  FORBIDDEN:['Bot tidak diizinkan mengirim ke chat ini. Periksa akses bot.','This bot cannot send to this chat. Check bot permissions.'],
  REQUEST:['Telegram menolak permintaan. Periksa chat yang terhubung.','Telegram rejected the request. Check the linked chat.'],
  LIMIT:['Telegram membatasi jumlah pesan. Coba lagi nanti.','Telegram rate limit reached. Try again later.'],
  VAULT:['Server tidak dapat membuka token tersimpan. Hubungi administrator.','The server could not read the stored token. Contact an administrator.'],
  SERVICE:['Telegram belum mengonfirmasi pengiriman. Periksa chat Anda.','Telegram did not confirm delivery. Check your chat.'],
};
const messages:Record<string,[string,string]>={
  refresh:['Pembaruan dataset gagal','Dataset refresh failed'],
  refresh_duplicate:['Pembaruan gagal karena kunci ganda','Duplicate keys prevented refresh'],
  duplicate:['Kunci ganda ditemukan','Duplicate keys found'],
  identical:['Baris identik ditemukan','Identical rows found'],
  empty:['Dataset aktif kosong','Active dataset is empty'],
  null_key:['Ada baris tanpa nilai kunci','Missing key values'],
  null_date:['Ada baris tanpa tanggal','Missing dates'],
  stale:['Data melewati batas usia yang ditetapkan','Data is older than the configured limit'],
  scan:['Pemeriksaan kualitas gagal','Quality scan failed'],
  pending:['Perubahan historis menunggu keputusan PIC','Historical changes await review'],
  validation:['Pemeriksaan data historis gagal','Historical check failed'],
  setup:['Konfigurasi pemeriksaan historis gagal','Historical check setup failed'],
};
const errors:Record<string,[string,string]>={
  RESOLVED:['Temuan sudah tidak aktif atau akses Anda berubah.','This alert is no longer active or your access has changed.'],
  NO_DETAIL:['Detail dataset tidak tersedia untuk akun ini.','Dataset details are unavailable for this account.'],
  INVALID_TOKEN:['Format token tidak sesuai.','Invalid token format.'],
  BOT_FAILED:['Bot tidak dapat diverifikasi. Periksa token dan koneksi Telegram.','Could not verify the bot. Check the token and network.'],
  INVALID_CODE:['Kode salah atau kedaluwarsa. Maksimal 5 percobaan.','Incorrect or expired code. Up to 5 attempts.'],
  INVALID_CHAT:['Gunakan Chat ID pribadi berupa angka positif.','Enter a positive numeric private Chat ID.'],
  LINK_FAILED:['Kode gagal terkirim. Tekan Start di bot dan periksa Chat ID.','Delivery failed. Start the bot and check your Chat ID.'],
  WAIT:['Tunggu satu menit sebelum meminta kode lagi.','Wait a minute before requesting another code.'],
  TEST_WAIT:['Tunggu 30 detik sebelum mengirim tes lagi.','Wait 30 seconds before sending another test.'],
  UNVERIFIED:['Verifikasi chat Telegram Anda terlebih dahulu.','Verify your Telegram chat first.'],
  FORBIDDEN:['Akses ditolak. Periksa izin atau masuk kembali.','Access denied. Check permissions or sign in again.'],
  AUTH_REQUIRED:['Silakan masuk kembali.','Please sign in again.'],
};
type Tab='inbox'|'telegram'|'admin';
type View='active'|'resolved'|'all';

const statusIcons={ok:CircleCheck,review:AlertTriangle,fail:OctagonAlert,wait:Clock};
// Match the failure kinds used by the notification card service.
const failures=new Set(['refresh','refresh_duplicate','scan','validation','setup']);

function StatusCard({box,en}:{box:Inbox;en:boolean}){
  const t=(id:string,english:string)=>en?english:id;
  const {rows,count,unavailable}=box.card;
  const state=unavailable?'wait':box.card.state;
  const headline={ok:t('Aman','All clear'),review:t('Perlu ditinjau','Needs review'),
    fail:t('Ada kegagalan','Failure detected'),wait:t('Belum lengkap','Incomplete')};
  const tags={...headline,review:t('Tinjau','Review'),fail:t('Gagal','Failed')};
  const title=unavailable?t('Status tidak tersedia','Status unavailable'):headline[state];
  const {themeId}=useTheme();
  const Icon=themeId==='crimson-nebula'?statusIcons[state]:{ok:Check,review:ListFilter,fail:AlertTriangle,wait:Clock}[state];
  const stamp=new Date(box.asOf).toLocaleString(en?'en-GB':'id-ID',{
    timeZone:'Asia/Jakarta',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
  const findings=(n:number)=>n+' '+t('temuan aktif',n===1?'active alert':'active alerts');
  return <section className="ca-alert-card" data-state={state}>
    <div className="ca-card-top"><b>CoreAnalytics</b><time>{stamp} WIB</time></div>
    <div className="ca-card-hero">
      <div><small>{t('Status data','Data status')}</small>
        <h2>{title}</h2>
        {state==='wait'?t('Periksa kembali di Data Studio','Check again in Data Studio'):findings(count)}
      </div>
      <span className="ca-card-orb"><Icon aria-hidden size={36} strokeWidth={2.6}/></span>
    </div>
    {rows.map(row=><div key={row.topic} className="ca-card-line" data-state={row.state}>
      {row.topic==='health'?<Database/>:<ShieldCheck/>}
      <div><b>{row.topic==='health'?'Data Health':'Data Forensics'}</b>
        <span>{row.count?findings(row.count):!row.total?t('Hasil belum tersedia','No checks available'):
          row.complete===row.total?row.total+' '+t('dataset diperiksa',row.total===1?'dataset checked':'datasets checked'):
          t(`${row.complete} dari ${row.total} dataset diperiksa`,`${row.complete} of ${row.total} datasets checked`)}</span>
      </div>
      <strong>{tags[row.state]}</strong>
    </div>)}
  </section>
}

export default function DataNotifications(props:Props){
  return import.meta.env.VITE_DATA_ALERTS==='YES_LOCAL_ONLY'?<Center {...props}/>:null;
}

function Center({settings=false,authorizedRoutes=[],onOpen}:Props){
  const crimson=useTheme().themeId==='crimson-nebula';
  const {language}=useSpotlightLanguage();
  const en=language==='en',t=(id:string,english:string)=>en?english:id;
  const [box,setBox]=useState<Inbox>();
  const [tab,show]=useState<Tab|null>(null);
  const [view,setView]=useState<View>('active');
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
  const [notice,notify]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const loading=useRef(false);
  const previousKeys=useRef<Set<string>|null>(null);
  const [preview,setPreview]=useState<Item>();
  useEffect(()=>{
    if(!preview)return;
    const timeout=window.setTimeout(()=>setPreview(undefined),6000);
    return ()=>window.clearTimeout(timeout);
  },[preview]);
  const previewState=preview&&failures.has(preview.kind)?'fail':'review';
  const PreviewIcon=statusIcons[previewState];
  const active=box?.items??[];
  const resolved=box?.resolved??[];
  const unread=active.filter(i=>!i.read);
  const lists={active,resolved,all:[...active,...resolved]};
  const labels={active:t('Aktif','Active'),resolved:t('Selesai','Resolved'),all:t('Semua','All')};
  const visible=lists[view];
  const demos=visible.filter(i=>i.demo);
  const demoLabel=t('Simulasi','Demo');
  const tg=box?.telegram;
  const late=tg?.dailyNext&&(tg.overdue||tg.dailyOk===false);
  const reason=(code?:string)=>deliveryErrors[code??'']?.[en?1:0]??t('Penyebab belum tercatat. Coba tes ulang.','No reason recorded. Try another test.');
  const date=(time:string)=>new Date(time).toLocaleString(en?'en-GB':'id-ID',{timeZone:'Asia/Jakarta',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' WIB';

  async function load(body?:Record<string,unknown>,success=''):Promise<Inbox|undefined>{
    if(loading.current)return;
    loading.current=true;setBusy(true);fail('');notify('');
    try{
      const response=await fetch('/voice-api/api/studio/notifications',{credentials:'include',cache:'no-store',
        method:body?'POST':'GET',headers:body?{'Content-Type':'application/json',...managementCsrfHeaders()}:undefined,
        body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(body?30000:15000)});
      const result=await response.json();
      if(!response.ok||!result.success)throw Error(result.code);
      // The first fetch is the baseline, including on workspace switches.
      // Dismissing a preview never changes the bell's read receipts.
      if(!settings){
        const inbox:Inbox=result.data;
        const previous=previousKeys.current;
        const items=inbox.items??[];
        previousKeys.current=new Set(items.map(item=>item.key));
        const fresh=previous&&crimson&&!dialog.current?.open&&inbox.card?.count>0&&!inbox.card.unavailable&&inbox.card.state!=='ok'
          ?items.filter(item=>!item.read&&!item.demo&&!previous.has(item.key)):[];
        setPreview(fresh.find(item=>failures.has(item.kind))??fresh[0]);
      }
      setBox(result.data);notify(success);
      return result.data;
    }catch(e){
      if(!body){setBox(undefined);setPreview(undefined)}
      fail(e instanceof Error?e.message:'UNAVAILABLE');
    }finally{loading.current=false;setBusy(false)}
  }
  const sync=useEffectEvent(()=>{if(!document.hidden)void load()});
  useEffect(()=>{
    if(settings)return;
    const refresh=()=>sync();
    refresh();
    const timer=window.setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh)};
  },[settings]);
  function open(){
    setPreview(undefined);
    setView('active');
    show(settings?'telegram':'inbox');
    dialog.current?.showModal();
    void load();
  }
  function switchTab(value:Tab){fail('');notify('');show(value)}
  async function openFinding(item:Item){
    const module=item.category==='forensics'?'forensics':'datasets';
    if(!onOpen||!item.datasetId||!authorizedRoutes.includes(studioRoutes[module])){
      fail('NO_DETAIL');return;
    }
    const updated=await load(item.resolvedAt||item.read?undefined:{action:'read',keys:[item.key]});
    if(!updated||!dialog.current?.open)return;
    const current=item.resolvedAt?updated.resolved:updated.items;
    if(!current?.some(i=>i.key===item.key&&i.datasetId===item.datasetId&&i.category===item.category)){
      fail('RESOLVED');return;
    }
    dialog.current.close();
    onOpen({module,datasetId:item.datasetId});
  }
  const title=settings?t('Pengaturan Telegram','Telegram settings'):t('Notifikasi','Notifications');
  const bellLabel=title+' · '+unread.length+' '+t('belum dibaca','unread')+
    (error?t(' · Gagal memuat notifikasi',' · Notification error'):late?t(' · Laporan terlambat',' · Report overdue'):'');
  const topics=<div className="ca-alert-topics">
    <label><input type="checkbox" name="health" defaultChecked={tg?.health??true}/> Data Health</label>
    <label><input type="checkbox" name="forensics" defaultChecked={tg?.forensics??true}/> Data Forensics</label>
    <label><input type="checkbox" name="daily" defaultChecked={tg?.daily??true}/> {t('Laporan harian','Daily report')} · 07.00 WIB</label>
  </div>;
  return <>
    {settings?<button className="ca-alert-config" type="button" onClick={open}><Send size={15}/> Telegram</button>:
      <button type="button" className="studio-header-button ca-alert-bell" title={bellLabel} aria-label={bellLabel} aria-haspopup="dialog" onClick={open}>
        <Bell size={15} aria-hidden/>
        {unread.length>0?<b className="ca-alert-badge" aria-hidden>{unread.length>99?'99+':unread.length}</b>:
          (error||late)?<b className="ca-alert-warning" aria-hidden>!</b>:null}
      </button>}
    {crimson&&preview&&<div className="ca-alert-summary" data-state={previewState} aria-live="polite">
      <button type="button" onClick={open} aria-haspopup="dialog">
        <PreviewIcon size={21} aria-hidden/>
        <span><strong>{previewState==='fail'?t('Ada kegagalan','Failure detected'):t('Perlu ditinjau','Needs review')}</strong>
          <small>{preview.name}</small>
        </span>
      </button>
      <button type="button" aria-label={t('Tutup pratinjau','Dismiss preview')} onClick={()=>setPreview(undefined)}><X size={16} aria-hidden/></button>
    </div>}
    {createPortal(<dialog ref={dialog} className="ca-alert-modal" data-settings={settings} aria-label={title} onClose={e=>{if(!e.currentTarget.open){show(null);notify('')}}} onKeyDown={e=>e.stopPropagation()}>
      {tab&&<>
        <div className="ca-alert-head">{settings?<Send size={16}/>:<Bell size={17}/>}<strong>{title}</strong>
          <button type="button" aria-label={t('Muat ulang','Refresh')} disabled={busy} onClick={()=>load()}><RefreshCw size={16}/></button>
          <button type="button" aria-label={t('Tutup','Close')} onClick={()=>dialog.current?.close()}><X size={18}/></button>
        </div>
        {settings&&<nav>{(['telegram',...(box?.admin?['admin']:[])] as Tab[]).map(k=>
          <button type="button" key={k} aria-pressed={tab===k} onClick={()=>switchTab(k)}>
            {k==='telegram'?t('Telegram saya','My Telegram'):t('Bot sistem','System bot')}
          </button>)}</nav>}
        {!settings&&<nav className="ca-alert-tabs" aria-label={t('Status notifikasi','Notification status')}>
          {(['active','resolved','all'] as const).map(k=>
            <button type="button" key={k} data-view={k} aria-pressed={view===k} onClick={()=>setView(k)}>
              {labels[k]}{box&&<span>{lists[k].length}</span>}
            </button>)}
        </nav>}
        <div className="ca-alert-scroll" key={tab+view}>
          {error&&<p role="alert">{errors[error]?.[en?1:0]??t('Tidak dapat memproses notifikasi. Coba muat ulang.','Unable to process notifications. Try refreshing.')}</p>}
          {notice&&<p role="status"><Check size={15}/> {notice}</p>}
          {busy&&!box&&<p>{t('Memuat…','Loading…')}</p>}
          {box&&tab==='inbox'&&<>
            {view==='active'?(box.card?<StatusCard box={box} en={en}/>:<p role="alert">{t('Status belum tersedia','Status unavailable')}</p>):
              <p className="ca-alert-retention"><Clock size={15}/>{t('Riwayat tersimpan 30 hari sejak masalah selesai.','History is kept for 30 days after resolution.')}</p>}
            {late&&<p role="alert">{t('Laporan Telegram terlambat. Periksa Telegram di Grup & akses.','Report overdue. Check Telegram in Groups & access.')}</p>}
            {view!=='resolved'&&!!active.length&&<div className="ca-alert-count"><b aria-live="polite">{unread.length} {t('belum dibaca','unread')}</b>
              {!!unread.length&&<button type="button" disabled={busy} onClick={()=>load({action:'read',keys:unread.map(i=>i.key)})}>
                <CheckCheck size={16}/>{t('Tandai semua dibaca','Mark all read')}</button>}</div>}
            {!visible.length&&<p className="ca-alert-rest">{view==='resolved'?t('Belum ada temuan yang selesai dalam 30 hari terakhir.','No alerts resolved in the last 30 days.'):
              view==='active'?t('Tidak ada notifikasi aktif.','No active notifications.'):t('Belum ada notifikasi.','No notifications yet.')}</p>}
            {visible.map(item=>{
              const forensic=item.category==='forensics';
              const subject=(item.demo?demoLabel+' · ':'')+(messages[item.kind]?.[en?1:0]??item.kind);
              const readLabel=item.read?t('Sudah dibaca','Read'):t('Tandai dibaca','Mark as read');
              const done=!!item.resolvedAt;
              const status=done?'ok':failures.has(item.kind)?'fail':'review';
              const StatusIcon=statusIcons[status];
              return <article key={item.key} data-read={done||item.read} data-demo={item.demo} data-resolved={done} data-state={crimson?status:undefined}>
                <div className="ca-alert-meta">{forensic?<ShieldCheck size={15}/>:<Database size={15}/>}
                  {forensic?'Data Forensics':'Data Health'}{item.demo&&<span className="ca-demo-tag">{demoLabel}</span>}
                  <span className="ca-alert-state">{crimson?<StatusIcon aria-hidden size={15}/>:done&&<Check size={14}/>}{done?labels.resolved:labels.active}</span>
                  {!done&&!item.read&&<span className="ca-alert-dot" aria-hidden/>}</div>
                <h3>{messages[item.kind]?.[en?1:0]??item.kind}</h3>
                <b>{item.name}</b>
                <div className="ca-alert-times">
                  <span>{t('Terjadi','Occurred')} <time dateTime={item.time}>{date(item.time)}</time></span>
                  {item.resolvedAt&&<span>{labels.resolved} <time dateTime={item.resolvedAt}>{date(item.resolvedAt)}</time></span>}
                </div>
                <div className="ca-alert-row-actions">
                <button type="button" className="ca-alert-open" disabled={busy} onClick={()=>openFinding(item)}
                  aria-label={t('Buka','Open')+' '+(forensic?'Data Forensics':'Data Health')+' · '+subject+' · '+item.name}>
                  {t('Buka','Open')} {forensic?'Data Forensics':'Data Health'} <ArrowUpRight size={15}/></button>
                {!done&&(item.read?<span className="ca-alert-seen"><CheckCheck size={16}/>{readLabel}</span>:
                  <button type="button" className="ca-alert-read" disabled={busy} aria-label={readLabel+' · '+subject+' · '+item.name}
                    onClick={()=>load({action:'read',keys:[item.key]})}><Check size={14}/>{readLabel}</button>)}
                </div>
              </article>
            })}
            {!!demos.length&&<div className="ca-demo-tools">
              <p>{t('Simulasi membuka detail asli tanpa mengubah status data atau mengirim Telegram.','Demo alerts open live details without changing data status or sending Telegram messages.')}</p>
              {demos.some(i=>!i.resolvedAt)&&<button type="button" disabled={busy} onClick={async()=>{
                if((await load({action:'resolve_demo'}))?.resolved?.some(i=>i.demo))setView('resolved');
              }}>{t('Simulasikan pemulihan','Simulate recovery')}</button>}
              <button type="button" disabled={busy||!demos.some(i=>i.read||i.resolvedAt)} onClick={async()=>{
                if(await load({action:'reset_demo'}))setView('active');
              }}>
                <RefreshCw size={14}/>{t('Ulangi simulasi','Replay demo')}</button>
              <button type="button" disabled={busy} onClick={()=>load({action:'dismiss_demo'})}>{t('Hapus contoh','Remove examples')}</button>
            </div>}
            {view==='active'&&active.length>demos.length&&<p>{t('Temuan yang pulih pindah ke Selesai selama 30 hari. Menandai dibaca tidak menyetujui perubahan data.','Cleared alerts move to Resolved for 30 days. Marking an alert read does not approve changes.')}</p>}
          </>}
          {settings&&box&&tab==='admin'&&(box.admin?<form onSubmit={async e=>{
            e.preventDefault();
            const field=e.currentTarget.elements.namedItem('token') as HTMLInputElement;
            if(tg?.bot&&!await coreConfirm(t('Mengganti bot memutus semua chat terhubung. Lanjutkan?','Replacing the bot disconnects all linked chats. Continue?')))return;
            void load({action:'bot',token:field.value.trim()},t('Bot terverifikasi dan tersimpan.','Bot verified and saved.'));
            field.value='';
          }}>
            <h3>{tg?.bot?'@'+tg.bot:t('Hubungkan bot CoreAnalytics','Connect a CoreAnalytics bot')}</h3>
            <p>{t('Bot ini digunakan bersama. Setiap pengguna memilih dan memverifikasi chat pribadinya di Telegram saya.','This bot is shared. Each user verifies a private chat under My Telegram.')}</p>
            <label>{t('Token baru dari BotFather','New token from BotFather')}<input type="password" name="token" autoComplete="new-password" required maxLength={120}/></label>
            <p>{t('Token disimpan terenkripsi. Menggantinya memerlukan verifikasi ulang semua chat.','The token is encrypted at rest. Replacing it requires every chat to reconnect.')}</p>
            <button className="primary" disabled={busy}>{t('Verifikasi dan simpan bot','Verify and save bot')}</button>
            {tg?.bot&&<button type="button" disabled={busy} onClick={async ()=>await coreConfirm(t('Putuskan bot dan semua chat?','Disconnect this bot and all chats?'))&&load({action:'remove_bot'})}>{t('Putuskan bot','Disconnect bot')}</button>}
          </form>:<p>{t('Hanya pengelola grup yang dapat mengatur bot.','Only group administrators can configure the bot.')}</p>)}
          {settings&&box&&tab==='telegram'&&(!tg?.bot?<p>{t('Minta pengelola Grup & akses mengatur bot Telegram terlebih dahulu.','Ask a Groups & access administrator to set up the Telegram bot first.')}</p>:<>
            <div className="ca-alert-connection">
              <div><h3>@{tg.bot}</h3>{tg.verified&&<span>{t('Terhubung','Connected')} · ••••{tg.suffix}</span>}</div>
              {tg.verified&&<button type="button" className="primary ca-alert-test" disabled={busy} onClick={()=>load({action:'test'})}>
                <Send size={15}/>{t('Kirim tes Telegram','Send Telegram test')}</button>}
            </div>
            {tg.verified&&tg.testAt&&<p role={tg.testOk?'status':'alert'}>
              {tg.testOk?t('Telegram menerima pesan tes. Periksa chat Anda.','Telegram accepted the test. Check your chat.'):
                t('Tes gagal. ','Test failed. ')+reason(tg.testError)} · {date(tg.testAt)}</p>}
            {tg.verified&&<article className="ca-alert-schedule">
              <b>{t('Laporan harian','Daily report')} · 07.00 WIB</b>
              {tg.dailyAttempt&&<p>{tg.dailyOk?t('Terakhir terkirim','Last sent'):t('Terakhir gagal','Last failed')} · {date(tg.dailyAttempt)}</p>}
              {!tg.dailyNext?<p>{tg.daily?t('Pilih setidaknya satu topik untuk menerima laporan.','Select at least one topic to receive reports.'):t('Tidak aktif','Disabled')}</p>:
                late?<p role="alert">{tg.dailyOk===false?reason(tg.dailyError)+t(' Sistem mencoba lagi setiap 15 menit.',' Retrying every 15 minutes.'):
                  t('Laporan terlambat. Periksa layanan notifikasi.','Report overdue. Check the notification service.')}</p>:
                <p>{t('Berikutnya','Next')} · {date(tg.dailyNext)}</p>}
              {tg.sent&&<p>{t('Temuan terakhir dikirim','Last new alert sent')} · {date(tg.sent)}</p>}
              {tg.recoverySent&&<p>{t('Notifikasi selesai terakhir dikirim','Last resolution sent')} · {date(tg.recoverySent)}</p>}
              {tg.recoveryError&&<p role="alert">{t('Notifikasi selesai gagal dikirim. ','Resolution delivery failed. ')+reason(tg.recoveryError)}</p>}
              {tg.error&&<p role="alert">{t('Pengiriman temuan gagal. Temuan aktif dicoba lagi setelah 15 menit.','Alert delivery failed. Active alerts retry in 15 minutes.')}</p>}
            </article>}
            <p>{t('Temuan baru dan selesai diperiksa setiap menit. Telegram menampilkan nama dataset dan jenis temuan sesuai akses dan topik pilihan Anda. Isi baris data tidak dikirim. Laporan pagi tetap dikirim meski tidak ada temuan.','New and resolved alerts are checked every minute. Telegram shows dataset names and findings based on your access and selected topics. Data rows are excluded. Morning reports include days with no alerts.')}</p>
            {!tg.verified&&tg.pending&&<form onSubmit={e=>{e.preventDefault();void load({action:'verify',code:new FormData(e.currentTarget).get('code')},t('Chat terhubung.','Chat connected.'))}}>
              <label>{t('Kode 6 angka dari Telegram','6-digit code from Telegram')} ••••{tg.suffix}
                <input name="code" inputMode="numeric" pattern="[0-9]{6}" required autoComplete="one-time-code"/></label>
              <button disabled={busy} className="primary">{t('Verifikasi dan aktifkan','Verify and enable')}</button>
            </form>}
            <form key={[tg.verified,tg.suffix,tg.health,tg.forensics,tg.daily].join('-')} onSubmit={e=>{
              e.preventDefault();const data=new FormData(e.currentTarget);
              void load({action:tg.verified?'topics':'link',chat:data.get('chat'),health:data.has('health'),forensics:data.has('forensics'),daily:data.has('daily')},
                tg.verified?t('Preferensi disimpan.','Preferences saved.'):t('Kode dikirim dan berlaku 10 menit.','Code sent. Valid for 10 minutes.'));
            }}>
              {!tg.verified&&<>
                <p>{t('Buka','Open')} <a href={'https://t.me/'+tg.bot} target="_blank" rel="noreferrer">@{tg.bot}</a> {t('dan tekan Start. Masukkan Chat ID pribadi Anda.','and press Start. Enter your private Chat ID.')}</p>
                <label>Chat ID<input name="chat" required inputMode="numeric" pattern="[1-9][0-9]{3,15}" autoComplete="off"/></label>
              </>}
              {topics}
              <div className="ca-alert-actions">
                <button className={tg.pending&&!tg.verified?'':'primary'} disabled={busy}>{tg.verified?t('Simpan pilihan','Save preferences'):t('Kirim kode verifikasi','Send verification code')}</button>
                {tg.verified&&<button type="button" disabled={busy} onClick={()=>load({action:'disconnect'})}>{t('Putuskan chat','Disconnect chat')}</button>}
              </div>
            </form>
          </>)}
        </div>
      </>}
    </dialog>,document.body)}
  </>
}
