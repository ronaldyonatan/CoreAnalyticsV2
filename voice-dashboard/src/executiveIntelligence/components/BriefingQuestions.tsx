import { LasikComparison } from './LasikComparison';
import { areas, globalIndex, supportsLasikQuestion, lasikStory, matchLasik } from '../data/lasik';
import { briefingCommand, voiceLabel, type BriefingVoice } from '../engine/briefingVoice';
import { codes, updated, liveQuestion, comparison, type Feed, type Panel } from '../data/idx';
import { matchPeers } from '../data/briefingPeers';
import { FilingPanel } from './FilingStatus';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { PeerComparison } from './PeerComparison';
import { answerFor, narrate, isPeer, type Choice } from '../data/briefingAnswers';
import { source, views, type Row } from '../data/briefingAnalysis';
import { cancelFridaySpeech, speakFriday } from '../engine/speech';
import './briefing-questions.css';

const amount = (n:number) => (n/1000).toLocaleString('id-ID',{maximumFractionDigits:3});
const signed = (n:number) => (n>0?'+':'') + amount(n);
const rate = (r:Row) => r.previous>0 && r.current>=0
  ? (r.change>0?'+':'')+(100*r.change/r.previous).toLocaleString('id-ID',{maximumFractionDigits:1})+'%' : '';
const impact = (r:Row) => r.cost ? -r.change : r.change;
const prompts = ['Kenapa net profit turun 42%?', 'Bandingkan dengan pesaing','Pesaing LASIK','Pasien LASIK','Pendapatan LASIK', 'RS & klinik mata lainnya', 'Beban keuangan', 'Kinerja LASIK', 'Laba usaha per wilayah', 'Arus kas operasi', 'Neraca', 'IPO'];
type Result = Choice & {question:string;panel?:Panel};
function movement(r:Row) {
  return r.label+' '+(r.change<0?'turun':'naik')+' '+amount(Math.abs(r.change))+' miliar rupiah.';
}

function Analysis({result, select, drill, openScene, lasik}:{
  result:Result; lasik:()=>void; select:(index:number)=>void; drill:(key:string)=>void; openScene:(i:number)=>void;
}) {
  const view=views[result.key];
  const focus=view.rows[result.focus];
  const total=view.total ?? focus;
  const detail=focus.next ? views[focus.next] : undefined;
  const biggest=detail?.rows[detail.focus];
  const max=Math.max(...view.rows.map(r=>Math.abs(r.change)));
  const previous=view.balance?'31 Des 2025':'9M 2025';
  const current=view.balance?'30 Sep 2026':'9M 2026';
  const costView=view.total?.cost;
  const tone=(n:number)=>view.balance?'neutral':(costView?-n:n)<0?'loss':'gain';
  return <>
    <div className="bq-summary" aria-live="polite">
      <div><small>{view.title} · {current}</small>
        <h2>{result.focus===view.focus ? view.insight : movement(focus)}</h2>
      </div>
      <div className="bq-kpi"><small>{total.label} · Rp miliar</small>
        <strong>{amount(total.current)}</strong> <b className={tone(total.change)}>{rate(total)||signed(total.change)}</b>
      </div>
    </div>
    <div className="bq-grid">
      <div className="bq-chart">
        <header><strong>{view.total ? 'Kontribusi terhadap perubahan' : 'Perubahan posisi'}</strong><small>Rp miliar</small></header>
        <div className="bq-line bq-labels"><span>Pilih pos</span><span>{previous}</span><span>{current}</span><span>−　 0　 +</span><span>{view.total?'Dampak':'Selisih'}</span></div>
        {view.rows.map((r,i)=>{
          const n=impact(r), width=Math.abs(n)*50/max;
          return <button key={r.label} type="button" className="bq-line" aria-pressed={i===result.focus} onClick={()=>select(i)}>
            <span>{r.label}{r.next && ' ›'}</span><span>{amount(r.previous)}</span><span>{amount(r.current)}</span>
            <span className="bq-track"><i className={tone(n)} style={{left:(n<0?50-width:50)+'%',width:width+'%'}} /></span>
            <b className={tone(n)}>{signed(n)}</b>
          </button>;
        })}
        {view.total && <div className="bq-line bq-total"><span>{total.label}</span><span>{amount(total.previous)}</span><span>{amount(total.current)}</span><span/><b className={tone(total.change)}>{signed(total.change)}</b></div>}
        <small>{view.caution}</small>
      </div>
      <aside className="bq-focus">
        <small>◎　FOKUS · {view.note}</small>
        <h3>{focus.label}</h3>
        <strong className={tone(impact(focus))}>{signed(focus.change)} M {rate(focus) && ' · '+rate(focus)}</strong>
        {focus.cost && <p>Dampak terhadap {total.label.toLowerCase()} <b>{signed(impact(focus))} M</b></p>}
        {detail && biggest ? <>
          <hr/><small>{detail.note} · Rincian pos</small>
          <h4>{biggest.label}</h4>
          <strong>{signed(biggest.change)} M</strong>
          {detail.total?.cost && biggest.change>0 && focus.change>0 && <p>{(100*biggest.change/focus.change).toLocaleString('id-ID',{maximumFractionDigits:1})}% dari kenaikan pos ini.</p>}
          <button onClick={()=>drill(focus.next!)}>Buka rincian →</button>
        </> : <>{[[previous,focus.previous],[current,focus.current]].map(([label,n])=>
          <div className="bq-compare" key={label}><small>{label} · {amount(Number(n))} M</small>
            <div style={{width:Math.abs(Number(n))*100/Math.max(1,Math.abs(focus.current),Math.abs(focus.previous))+'%'}}/>
          </div>)}</>}
        {result.key==='services' && result.focus===2 && <button onClick={lasik}>Lihat pesaing LASIK →</button>}
        <details><summary>Penjelasan CORA</summary><p>{narrate(result,result.question)}</p></details>
        <p>Data publik menunjukkan perubahan pos. Penyebab operasional perlu dikonfirmasi.</p>
        <a href={source.url} target="_blank" rel="noreferrer">Laporan JECX · 30 Sep 2026 ↗</a>
        <button onClick={()=>openScene(view.scene)}>Lihat slide {view.scene+1}</button>
      </aside>
    </div>
  </>;
}

export default function BriefingQuestions({ onScene, open, setOpen, voice, feed }: {
  feed?:Feed;
  onScene: (index: number) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  voice?: BriefingVoice;
}) {
  const [text,setText]=useState('');
  const [history,setHistory]=useState<Result[]>([]);
  const [message,setMessage]=useState('');
  const [speaking,setSpeaking]=useState(false);
  const [followUp,setFollowUp]=useState(false);
  const [wakeCount,setWakeCount]=useState(0);
  const audioId=useRef(0);
  const stage=useRef<HTMLDivElement>(null);
  const active=history.at(-1);
  const live=updated(feed,'JECX');
  const changed=!!feed && codes.some(code=>!feed.reports[code]||updated(feed,code));
  const suggestions=live?['Laba bersih JEC','Bandingkan dengan pesaing','Pesaing LASIK','Pasien LASIK','Pendapatan LASIK','Margin dibanding pesaing','Beban keuangan','Kinerja LASIK','Arus kas operasi','Neraca']:prompts;
  function resolve(question:string):Choice|undefined{
    const q=question.toLowerCase().trim().replace(/[?.!]+$/,'');
    if(!changed || !feed?.reports.JECX)return answerFor(question,active);
    const lasik=matchLasik(q,active?.panel?.rows.some((r,i)=>i===active.panel?.focus && r.key==='lasik')?{key:'services',focus:2}:active);
    if(lasik===null)return;
    if(lasik)return supportsLasikQuestion(q,lasik,feed.reports.JECX)?lasik:undefined;
    const peer=matchPeers(q,active);
    if(peer?.key==='eyes')return answerFor(question,active);
    if(/prediksi|proyeksi|harga saham|target|ebitda|pangsa pasar|jumlah pasien|per pasien/.test(q))return;
    const report=feed.reports.JECX;
    if((q.match(/\b20\d{2}\b/g)??[]).some(y=>y!==report.end.slice(0,4)))return;
    if(peer)return peer;
    if(!live)return answerFor(question,active);
    return liveQuestion(feed,q,active)?{key:'idx',focus:0}:undefined;
  }
  const register=voice?.register;
  const listening=voice?.isListening;
  useEffect(()=>()=>{ audioId.current++; cancelFridaySpeech(); },[]);
  useEffect(()=>{stage.current?.scrollTo(0,0);},[history.length]);

  // Give a short conversational turn after opening or hearing an answer.
  // Outside this window the wake phrase is required again.
  useEffect(()=>{
    if (!open || !voice?.isEnabled || speaking) {
      setFollowUp(false);
      return;
    }
    setFollowUp(true);
    const timer=window.setTimeout(()=>setFollowUp(false),20000);
    return ()=>window.clearTimeout(timer);
  },[open,voice?.isEnabled,speaking,history,wakeCount]);

  function stopAudio(){
    audioId.current++;
    setSpeaking(false);
    cancelFridaySpeech();
  }
  function onClose(){
    stopAudio();
    setMessage(''); setText(''); setHistory([]);
    setOpen(false);
  }
  function back(){
    stopAudio(); setMessage('');
    setHistory(old=>old.slice(0,-1));
  }
  function show(question:string, choice=resolve(question)){
    stopAudio();
    if(!choice){
      setMessage('Topik atau periode belum tersedia. Pilih topik di bawah.');
      return;
    }
    const panel=feed && changed && isPeer(choice) && choice.key==='hospitals' ?
      comparison(feed,choice.metric??'salesGrowth',choice.focus) :
      feed && choice.key==='idx'?liveQuestion(feed,question.toLowerCase().replace(/[?.!]+$/,''),active):undefined;
    if(choice.key==='idx'&&!panel){setMessage('Rincian belum tersedia untuk periode ini.');return;}
    setMessage(''); setText('');
    setHistory(old=>[...old,{question,...choice,panel}]);
    if(choice.key==='lasikPeers'&&choice.patients)return;
    const story=choice.key==='lasikPeers'?lasikStory(choice.focus,feed?.reports.JECX,choice.site,choice.revenue,choice.continent,choice.snecTopic):panel?.story??narrate(choice,question);
    readStory(story);
  }
  function readStory(story:string){
    const id=++audioId.current;
    setSpeaking(true);
    void speakFriday(story,{lang:'id-ID'})
      .catch(()=>{if(id===audioId.current)setMessage('Audio tidak tersedia. Lihat hasil pada grafik.');})
      .finally(()=>{if(id===audioId.current)setSpeaking(false);});
  }

  const receive=useEffectEvent((transcript:string)=>{
    if(speaking || !voice?.isEnabled) return;
    const cmd=briefingCommand(transcript,open,followUp && !text.trim());
    if(!cmd) return;
    switch(cmd.action){
      case 'mute': voice.toggleListening(); return;
      case 'close': onClose(); return;
      case 'back': back(); return;
      case 'detail': {
        if(active?.key==='lasikPeers'){
          setMessage(active.focus===globalIndex?'Sebutkan wilayah untuk melihat sumber dan cakupannya.':'Sebutkan kota atau ucapkan “Global” untuk melihat pembanding internasional.');
          return;
        }
        if(active?.panel){
          if(active.key==='hospitals')show('Laba bersih JEC');
          else setMessage('Rincian tambahan belum tersedia di laporan BEI ini.');
          return;
        }
        if(active && isPeer(active) && active.key==='hospitals'){
          show(active.metric==='salesGrowth'?'Rincian pendapatan JEC':'Rincian laba bersih JEC',answerFor('buka rincian',active));
          return;
        }
        const key=active && !isPeer(active) && views[active.key].rows[active.focus].next;
        if(key) show(views[key].title,{key,focus:views[key].focus});
        else setMessage('Tidak ada rincian tambahan untuk pos ini.');
        return;
      }
      case 'open':
        setOpen(true); setMessage(''); setWakeCount(n=>n+1); return;
      case 'ask': {
        const choice=resolve(cmd.question);
        if(!choice && !briefingCommand(transcript,false,false)) return;
        setOpen(true);
        if(!choice) setText(cmd.question);
        show(cmd.question,choice);
      }
    }
  });
  useEffect(()=>{
    if(!register || speaking) return;
    register({lang:'id-ID',receive:transcript=>receive(transcript)});
    return ()=>register(undefined);
  },[register,speaking]);

  if(!open) return null;
  return <section className="briefing-qa" aria-label="Tanya CORA">
    <header>
      <div><small>✦　TANYA CORA　/　JECX</small><h1>{active?.question ?? 'Bagian mana yang ingin Anda telusuri?'}</h1></div>
      {history.length>1 && <button onClick={back}>← Sebelumnya</button>}
      <button onClick={onClose}>Kembali ke briefing</button>
    </header>
    <div className="bq-stage" ref={stage}>
      {active?.key==='lasikPeers' ? <LasikComparison snecTopic={active.snecTopic} continent={active.continent} eyes={active.eyes} patients={active.patients} read={readStory} revenue={active.revenue} branch={active.site} focus={active.focus} filing={feed?.reports.JECX}
        select={(focus,site,mode,continent)=>show((mode==='eyes'?'Tindakan per mata':mode==='patients'?'Pasien':mode==='revenue'?'Pendapatan':'Persaingan')+' LASIK · '+(continent??site??areas[focus]),
          {key:'lasikPeers',focus,site,continent,revenue:mode==='revenue',eyes:mode==='eyes',patients:mode==='patients'||mode==='eyes'})}/> : active?.panel ? <>
        {active.key==='hospitals' && <div className="bq-peers"><nav>{['Pendapatan','Laba induk','Margin','Beban administrasi'].map(label=>
          <button key={label} onClick={()=>show(label+' dibanding pesaing')}>{label}</button>)}</nav></div>}
        <FilingPanel panel={active.panel}/>
      </> : active && isPeer(active) ? <PeerComparison result={active} lasik={()=>show('Pesaing LASIK')} select={(choice,title)=>show(title,choice)}
        detail={()=>show(active.metric==='salesGrowth'?'Rincian pendapatan JEC':'Rincian laba bersih JEC',answerFor('buka rincian',active))}/> :
        active ? <Analysis result={active} lasik={()=>show('Pesaing LASIK')}
        select={focus=>{stopAudio();setMessage('');setHistory(old=>[...old.slice(0,-1),{...active,focus}]);}}
        drill={key=>show(views[key].title,{key,focus:views[key].focus})}
        openScene={index=>{onScene(index);onClose();}}/> :
        live && feed?.reports.JECX ? <div className="bq-start">
          {['profit','revenue','equity','cash'].map((key,i)=>{
            const label=['Laba bersih JEC','Pendapatan','Ekuitas','Arus kas operasi'][i];
            const v=feed.reports.JECX.values[key];
            return v && <button key={key} onClick={()=>show(label)}><small>{label} ↗</small><strong>{amount(v.current*1000)}</strong><span>Rp miliar</span></button>;
          })}
        </div> : <div className="bq-start">
          {['profit','services','balance','cash'].map((key,i)=>{
            const v=views[key],r=key==='services'?v.rows[2]:v.total??v.rows[1];
            return <button key={key} onClick={()=>show([prompts[0],'Kinerja LASIK','Neraca','Arus kas operasi'][i])}>
              <small>{r.label} ↗</small><strong className={key==='balance'?'neutral':'loss'}>{rate(r)}</strong>
              <span>{v.title}</span></button>;
          })}
        </div>}
    </div>
    <div className="bq-controls">
      {voice && <div className="bq-voice" role="status">
        {speaking ? 'CORA sedang menjawab…' : listening ?
          followUp && !text.trim() && active?.key==='lasikPeers' ? (active.focus===globalIndex?'Sebutkan wilayah, misalnya “Singapura” atau “Eropa”.':'Sebutkan kota, “Jaringan JEC”, atau “Global”.') :
          followUp && !text.trim() ? 'Silakan bertanya langsung. Ucapkan “Buka rincian” atau “Kembali ke briefing”.'
            : 'Ucapkan “CORA” diikuti pertanyaan Anda.' : voiceLabel(voice)}
      </div>}
      {message && <p role="status">{message}</p>}
      <nav aria-label="Contoh pertanyaan">{suggestions.map(q=><button key={q} onClick={()=>show(q)}>{q}</button>)}</nav>
      <form onSubmit={event=>{event.preventDefault();if(text.trim())show(text.trim());}}>
        <input autoFocus maxLength={200} value={text} onChange={event=>setText(event.target.value)} aria-label="Pertanyaan" placeholder="Tanya tentang laba, beban, layanan, atau wilayah…"/>
        {speaking ? <button type="button" onClick={stopAudio}>■ Hentikan jawaban</button> :
          voice && <button type="button" aria-pressed={voice.isEnabled} onClick={voice.toggleListening}>
            {voice.isEnabled?'🎙 Matikan suara':'🎙 Aktifkan suara'}</button>}
        <button type="submit" disabled={!text.trim()}>Kirim →</button>
      </form>
    </div>
  </section>;
}
