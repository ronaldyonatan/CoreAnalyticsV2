import { containsCoraWakeWord, normalizeVoiceTranscript } from './voiceCommandRegistry';

// This is a navigation gesture, not an authentication or authorization mechanism.
export function isCoraWakePhrase(text: string): boolean {
  return containsCoraWakeWord(text);
}

export function isCoraWakeOnly(text: string): boolean {
  const value = normalizeVoiceTranscript(text);
  return /^(?:(?:hey|hei|hi|hai) )?(?:cora|kora|quora|korah|kara|core a|core)$/.test(value) && isCoraWakePhrase(value);
}

export function isArchive101Command(text: string): boolean {
  const value = normalizeVoiceTranscript(text);
  const digits = value.split(' ').map(token => ({ satu: '1', one: '1', nol: '0', kosong: '0', zero: '0', oh: '0' } as Record<string, string>)[token] ?? token).join(' ');
  return /\b(?:arsip|archive)\b/.test(value)
    && (/\b(?:101|1 0 1|1 01|10 1)\b/.test(digits)
      || /\b(?:seratus satu|one hundred (?:and )?one)\b/.test(value));
}

export function selectCoraTranscript(alternatives: string[]): string {
  return alternatives.find(isArchive101Command)
    || alternatives.find(item => /\b(?:arsip|archive)\b/.test(normalizeVoiceTranscript(item)))
    || alternatives.find(isCoraWakePhrase) || alternatives[0] || '';
}

export function isIncompleteArchiveCommand(text: string): boolean {
  const value = normalizeVoiceTranscript(text);
  if (/^(?:(?:tolong|please)\s+)?(?:buka|bukakan|open)$/.test(value)) return true;
  if (!/\b(?:arsip|archive)\b/.test(value)) return false;
  const numberWords = /\b(?:\d+|nol|kosong|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|seratus|zero|one|two|three|four|five|six|seven|eight|nine|hundred)\b/;
  if (!numberWords.test(value)) return true;
  return /\b(?:satu|one|1)(?:\s+(?:nol|kosong|zero|oh|0))?$/.test(value);
}
