import {useEffect,useState} from 'react';
import {BellRing,Mail,Send} from 'lucide-react';

type Channel='email'|'telegram';
type Destination={
  available:boolean; target?:string; bot?:string; verified?:boolean; pending?:boolean;
  outcome?:'sent'|'retry'|'unknown'|'failed'; lastAt?:string;
};
type Props={actor:string;slug:string;t:(en:string,id:string)=>string};

export function QuotaChannels({actor,slug,t}:Props){
  const [channels,setChannels]=useState<Record<Channel,Destination>>();
  const [busy,setBusy]=useState(false);
  const [chat,setChat]=useState('');
  const [codes,setCodes]=useState({telegram:'',email:''});
  const [error,setError]=useState<{channel?:Channel;code:string}>();
  const errors:Record<string,string>={
    INVALID_CODE:t('Incorrect or expired code.','Kode salah atau kedaluwarsa.'),
    WAIT:t('Please wait a minute before resending.','Tunggu satu menit sebelum meminta kode lagi.'),
    INVALID_CHAT:t('Use your numeric private Chat ID.','Gunakan angka Chat ID pribadi Anda.'),
    INVALID_EMAIL:t('Check your account email address.','Periksa alamat email akun Anda.'),
    SEND_FAILED:t('Delivery failed. Check the destination or contact the administrator.','Pengiriman gagal. Periksa tujuan atau hubungi admin.'),
  };
  const outcomes={
    sent:t('Sent','Terkirim'),retry:t('Retry scheduled','Akan dicoba lagi'),
    failed:t('Failed','Gagal'),unknown:t('Delivery unconfirmed','Pengiriman belum terkonfirmasi'),
  };
  async function update(op:string,channel?:Channel,signal?:AbortSignal){
    setBusy(true);
    setError(undefined);
    try{
      const response=await fetch('/voice-api/api/local-org/quota-channels',{
        method:'POST',credentials:'same-origin',cache:'no-store',signal,
        headers:{'Content-Type':'application/json','X-Core-Organization':'local'},
        body:JSON.stringify({actor,slug,op,channel,chat:channel==='telegram'&&op==='request'?chat.trim():undefined,
          code:channel&&op==='verify'?codes[channel]:undefined}),
      });
      const data=await response.json();
      if(signal?.aborted) return;
      if(data.channels) setChannels(data.channels);
      if(!response.ok||!data.channels) setError({channel,code:data.code});
      if(channel) setCodes(prev=>({...prev,[channel]:''}));
      if(channel==='telegram'&&response.ok) setChat('');
    }catch{
      if(!signal?.aborted) setError({channel,code:'NETWORK'});
    }finally{if(!signal?.aborted) setBusy(false);}
  }
  useEffect(()=>{
    const controller=new AbortController();
    void update('status',undefined,controller.signal);
    return ()=>controller.abort();
  },[actor,slug]);
  const warning=(channel?:Channel)=>error&&error.channel===channel&&<small role="alert">
    {errors[error.code]??t('Unable to update notification settings.','Pengaturan notifikasi tidak dapat diperbarui.')}
  </small>;
  return <section className="org-quota-box org-channels" aria-busy={busy}>
    <header><BellRing size={17}/><strong>{t('Owner notifications','Notifikasi Owner')}</strong>
      <button type="button" disabled={busy} onClick={()=>update('status')}>{t('Refresh','Muat ulang')}</button></header>
    <small>{t('Verify each channel to get alerts when members or storage reach 80% and 100% of this organization’s quota.',
      'Verifikasi tiap kanal untuk menerima peringatan saat pengguna atau storage mencapai 80% dan 100% kuota organisasi ini.')}</small>
    {warning()}
    {channels&&<div className="org-channel-list">{(['email','telegram'] as const).map(channel=>{
      const item=channels[channel], telegram=channel==='telegram';
      const bot=item.bot?.replace(/^@/,'');
      return <form key={channel} data-channel={channel} onSubmit={e=>{
        e.preventDefault();
        if(!busy&&!item.verified) void update(item.pending?'verify':'request',channel);
      }}>
        <header>{telegram?<Send size={16}/>:<Mail size={16}/>}{telegram?'Telegram':'Email'}
          {item.verified&&<b>✓ {t('Active','Aktif')}</b>}</header>
        {!item.available?<small>{t('Not configured. Contact the platform admin.','Belum dikonfigurasi. Hubungi admin platform.')}</small>:<>
          {telegram&&bot&&/^\w+$/.test(bot)&&<small>
            {!item.verified&&!item.pending&&t('Press Start in ','Tekan Start di ')}
            <a href={'https://t.me/'+bot} target="_blank" rel="noopener noreferrer">@{bot} ↗</a>
          </small>}
          {item.target&&<small>{item.target}</small>}
          {item.verified?<>{item.outcome&&<small>{t('Last alert','Peringatan terakhir')} · {outcomes[item.outcome]}
            {item.lastAt&&' · '+new Date(item.lastAt).toLocaleString('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'short',timeStyle:'short'})+' WIB'}</small>}
            <button type="button" disabled={busy} onClick={()=>update('disconnect',channel)}>{t('Disconnect','Putuskan')}</button>
          </>:<>
            {item.pending?<><small>{t('Enter the code within 10 minutes.','Masukkan kode dalam 10 menit.')}</small>
              <input aria-label={t('Verification code','Kode verifikasi')} inputMode="numeric" required pattern="[0-9]{6}"
                autoComplete="one-time-code" maxLength={6} placeholder="000000" value={codes[channel]}
                onChange={e=>setCodes({...codes,[channel]:e.target.value})}/></>:telegram&&
              <input aria-label="Chat ID" placeholder={t('Private Chat ID','Chat ID pribadi')} inputMode="numeric" required
                pattern="[1-9][0-9]{3,15}" maxLength={16} value={chat} onChange={e=>setChat(e.target.value)}/>}
            <div><button type="submit" disabled={busy}>{item.pending?t('Verify','Verifikasi'):t('Send code','Kirim kode')}</button>
              {item.pending&&<button type="button" disabled={busy} onClick={()=>update('disconnect',channel)}>{t('Start over','Ulangi')}</button>}</div>
          </>}
        </>}
        {warning(channel)}
      </form>;
    })}</div>}
  </section>;
}
