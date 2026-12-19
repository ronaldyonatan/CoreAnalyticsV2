import type { LocalVoiceCommands } from '../../hooks/useVoiceCommand';
import { containsCoraWakeWord } from '../../voiceCommand/voiceCommandRegistry.ts';

export type BriefingVoice = {
  register: (commands?: LocalVoiceCommands) => void;
  isListening: boolean;
  isEnabled: boolean;
  toggleListening: () => void;
  status: string;
};

export function voiceLabel(voice: BriefingVoice) {
  if (voice.status === 'unsupported') return 'Suara tidak tersedia';
  if (['not-allowed','service-not-allowed'].includes(voice.status)) return 'Izinkan mikrofon di browser';
  if (voice.status === 'audio-capture') return 'Periksa mikrofon';
  if (voice.status === 'language-not-supported') return 'Bahasa suara tidak tersedia';
  if (!voice.isEnabled) return 'Aktifkan suara';
  return voice.isListening ? 'Mendengarkan' : 'Menghubungkan…';
}

type Command = {action: 'open' | 'close' | 'back' | 'detail' | 'mute'} | {action:'ask'; question:string};

export function briefingCommand(transcript: string, open: boolean, followUp: boolean): Command | undefined {
  const text = transcript.trim().replace(/[.!?]+$/, '').trim();
  const prefix = text.match(/^(?:(?:buka\s+)?(?:tanya|ask)\s+)?(?:(?:hei|hey|hai|hi|halo)\s+)?(?:cora|kora|quora|korah|kara|core a|core)\b[\s,.:!?-]*/i);
  const wake = prefix && containsCoraWakeWord(prefix[0]);
  if (!wake && !(open && followUp)) return;
  const question = (wake ? text.slice(prefix[0].length) : text).trim();
  if (/^(?:matikan (?:mikrofon|suara|mic)|mute)$/i.test(question)) return {action:'mute'};
  if (!question || /^(?:(?:buka|mulai) )?(?:tanya(?: jawab)?|sesi tanya jawab|saya mau (?:ber)?tanya)$/i.test(question)) return {action:'open'};
  if (open && /^(?:kembali ke (?:executive )?briefing|tutup(?: tanya(?: jawab| cora)?)?|selesai)$/i.test(question)) return {action:'close'};
  if (open && /^(?:sebelumnya|kembali|grafik sebelumnya|back)$/i.test(question)) return {action:'back'};
  if (open && /^(?:(?:buka|lihat|tampilkan) )?(?:rincian|detail)(?:nya)?$/i.test(question)) return {action:'detail'};
  return {action:'ask', question};
}
