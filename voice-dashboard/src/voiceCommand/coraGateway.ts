import { containsCoraWakeWord, GLOBAL_VOICE_COMMANDS, resolveVoiceCommand } from './voiceCommandRegistry';
import type { CoraLanguage } from './coraLanguage';

// Only ordinary dashboard navigation is accepted from the pre-login wake phrase.
// Authentication and the server-provided menu list still decide whether it opens.
const ordinaryRoutes = new Set(['company_performance', 'daily_tracking', 'iol_usage', 'revenue_composition', 'data_studio']);
export function resolveCoraWakeRoute(text: string): string | null {
  if (!containsCoraWakeWord(text)) return null;
  const route = resolveVoiceCommand(text, GLOBAL_VOICE_COMMANDS)?.routeKey;
  return route && ordinaryRoutes.has(route) ? route : null;
}

export function coraGreeting(name: string, language: CoraLanguage, direct: boolean, hour = new Date().getHours()): string {
  const person = name.trim() || (language === 'en' ? 'there' : 'Anda');
  if (language === 'en') {
    const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    return `${greeting}, ${person}. ${direct ? 'Here is your requested dashboard.' : 'How can I assist you?'}`;
  }
  const greeting = hour < 11 ? 'Selamat pagi' : hour < 15 ? 'Selamat siang' : hour < 18 ? 'Selamat sore' : 'Selamat malam';
  return `${greeting}, ${person}. ${direct ? 'Berikut dashboard yang Anda minta.' : 'Apa yang bisa saya bantu?'}`;
}

// The personalized greeting must stay local. If no matching local voice is
// installed, do not silently select a remote voice or a different language.
export async function speakLocalCoraGreeting(text: string, language: CoraLanguage, signal: AbortSignal): Promise<void> {
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined' || signal.aborted) return;
  if (!synth.getVoices().length) {
    await new Promise<void>(resolve => {
      let timer: number;
      const done = () => { window.clearTimeout(timer); synth.removeEventListener('voiceschanged', done); signal.removeEventListener('abort', done); resolve(); };
      timer = window.setTimeout(done, 700);
      synth.addEventListener('voiceschanged', done, { once: true });
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted || synth.getVoices().length) done();
    });
  }
  if (signal.aborted) return;
  const locale = language === 'en' ? 'en-US' : 'id-ID';
  const voices = synth.getVoices().filter(v => v.localService && v.lang.toLowerCase().split('-')[0] === language);
  const voice = voices.find(v => /female|woman|damayanti|siti|gadis|jenny/i.test(v.name)) || voices[0];
  if (!voice) return;
  await new Promise<void>(resolve => {
    let finished = false;
    let timer: number;
    const utterance = new SpeechSynthesisUtterance(text);
    const finish = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      utterance.onend = utterance.onerror = null;
      resolve();
    };
    const cancel = () => { finish(); try { synth.cancel(); } catch {} };
    utterance.lang = voice.lang || locale;
    utterance.voice = voice;
    utterance.rate = 0.95;
    utterance.pitch = 0.92;
    utterance.onend = finish;
    utterance.onerror = finish;
    signal.addEventListener('abort', cancel, { once: true });
    timer = window.setTimeout(cancel, 12000);
    if (signal.aborted) { finish(); return; }
    try { synth.resume(); synth.speak(utterance); } catch { finish(); }
  });
}
