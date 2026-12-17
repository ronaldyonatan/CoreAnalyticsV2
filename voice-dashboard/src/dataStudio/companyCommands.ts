import { COMPANY_PERFORMANCE_VOICE_COMMANDS, containsVoicePhrase, normalizeVoiceTranscript, resolveVoiceCommand } from '../voiceCommand/voiceCommandRegistry';
import { presentationCommand, resolveValues, type Plot } from './presentationCommands';
import type { Report } from './companyPanels';
import type { Site } from './companySource';

const reportCommands:Record<string,Report>={
  cp_quarter_revenue:'quarterly',cp_revenue_summary:'revenue',cp_material_summary:'material',cp_doctor_fee:'doctor',cp_pnl:'pnl',
};
const targets:Record<string,string>={
  cp_pnl_gross_profit:'gross-profit',cp_pnl_operating_profit:'operating-profit',cp_pnl_ebit:'ebit',
  cp_pnl_ebt:'ebt',cp_pnl_eat:'eat',cp_pnl_cogs:'c-o-g-s',cp_pnl_revenue:'revenue',
};
type Command = {
  action:'previous'|'reset'|'exit'|'help'|'all'|'layout'|'start'|'compare'|'left'|'right';
  ids?:string[]; sites?:string[]; mode?:'RADIANT'|'BAR'; target?:string; error?:string;
};

// Keep A–D, financial terms and facility commands local to these reports.
// Numbers and user aliases always come from the saved presentation settings.
export function companyCommand(input:string,plots:(Plot & {report:Report})[],sites:Site[]):Command|undefined{
  const text=normalizeVoiceTranscript(input).replace(/^(?:(?:(?:hey|hei|hai|hi) )?(?:cora|core|kora) |tolong )+/,'');
  if(!text || /\b(arsip|archive)\b/.test(text))return;
  const id=resolveVoiceCommand(text,COMPANY_PERFORMANCE_VOICE_COMMANDS)?.id??'';
  if(id==='cp_back_previous')return {action:'previous'};
  if(id==='cp_restore')return {action:'reset'};
  if(id==='cp_exit_compare' || /^(?:keluar(?: dari)?|tutup|akhiri|matikan) mode (?:perbandingan|komparasi|compare)$/.test(text))return {action:'exit'};
  if(/^(?:(?:aktifkan|buka|masuk(?: ke)?|tampilkan) )?(?:mode (?:perbandingan|komparasi|compare)|compare mode|bandingkan)$/.test(text))return {action:'start'};
  if(id==='cp_all_healthcare' || /\bseluruh (healthcare|cabang|unit bisnis|business unit|site|node)\b/.test(text))return {action:'all'};
  const comparison=/\b(bandingkan|compare|versus|vs|mode perbandingan|mode komparasi)\b/.test(text);
  const graph=/\b(grafik|panel|charts?|graphs?)\b/.test(text);
  const numbered=graph?text.replace(/\b([abcd])\b/g,letter=>String(letter.charCodeAt(0)-96)):text;
  const base=presentationCommand(numbered,plots);
  if(base && ['reset','previous','exit','help'].includes(base.action))return {action:base.action as Command['action']};
  const selected=new Set(base?.ids);
  const target=targets[id];
  const mode=id==='cp_radiant'?'RADIANT':id==='cp_bar'?'BAR':undefined;
  const byReport=(report:Report)=>{
    const plot=plots.find(p=>p.report===report);
    if(plot)selected.add(plot.id);
  };
  if(target || /\b(pnl|p n l|profit and loss|profit loss|laba rugi)\b/.test(text))byReport('pnl');
  else if(mode)byReport('quarterly');
  else if(!selected.size || !graph){
    for(const command of COMPANY_PERFORMANCE_VOICE_COMMANDS){
      const report=reportCommands[command.id];
      if(report && command.aliases.some(name=>!/\b(grafik|panel)\b/.test(name) && containsVoicePhrase(text,name)))byReport(report);
    }
  }
  if((graph && base?.error && !selected.size) || (!selected.size && (mode || target || reportCommands[id] || id==='cp_compare_pnl')))
    return {action:'layout',error:base?.error??'Panel tidak aktif dalam presentasi ini.'};
  const ids=selected.size?[...selected]:undefined;
  const side=base?.action==='right' || base?.action==='left';
  const facility=/\b(healthcare|cabang|unit bisnis|business unit|site|node|klinik)\b/.test(text);
  if(comparison || side || (facility && /\b(pilih|ubah|ganti|tampilkan|munculkan|buka|gunakan|filter|select|show|set|change)\b/.test(text))){
    const matches=resolveValues(text,sites.map(s=>s.healthcareName),true);
    const codes=matches.flatMap(name=>{
      const found=sites.filter(s=>s.healthcareName===name);
      return found.length===1?[found[0].healthcareID]:[];
    });
    if(comparison && codes.length<2 && /\b(dan|and|dengan|versus|vs)\b/.test(text))
      return {action:'compare',error:'Dua fasilitas belum dikenali. Sebutkan nama lengkap keduanya.'};
    return {action:comparison?'compare':/\b(kanan|right|bawah|bottom)\b/.test(text)?'right':'left',sites:codes,ids,mode,target};
  }
  if(ids)return {action:'layout',ids,mode,target};
  if(base?.error)return {action:'layout',error:base.error};
}
