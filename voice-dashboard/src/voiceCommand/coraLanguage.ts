// Session-scoped spoken language, independent of UI language and authorization.
export type CoraLanguage = 'id' | 'en';
let current: CoraLanguage = 'id';
export function getCoraLanguage(): CoraLanguage { return current; }
export function resetCoraLanguage(): void { current = 'id'; }
export function coraLocale(): string { return current === 'en' ? 'en-US' : 'id-ID'; }
export function detectCoraLanguage(text: string, fallback: CoraLanguage = current): CoraLanguage {
  const s = text.toLowerCase().normalize('NFKC');
  if (/\b(?:bahasa indonesia|speak indonesian|in indonesian)\b/.test(s)) return 'id';
  if (/\b(?:bahasa inggris|speak english|in english|english please)\b/.test(s)) return 'en';
  const id = s.match(/\b(?:hai|hei|arsip|buka|bukakan|tampilkan|jelaskan|tolong|pilih|semua|kembali|bagaimana|pendapatan|cabang|grafik|seratus|satu|nol|ubah|ganti|gunakan|lihat|selamat|saya|anda)\b/g)?.length ?? 0;
  const en = s.match(/\b(?:hi|hello|archive|open|show|explain|please|select|all|back|how|hundred|one|zero|change|switch|use|display|good|morning|evening)\b/g)?.length ?? 0;
  // Archive terminology takes precedence over wake words. Dashboard names are neutral.
  if (/\barsip\b/.test(s) && !/\barchive\b/.test(s)) return 'id';
  if (/\barchive\b/.test(s) && !/\barsip\b/.test(s)) return 'en';
  // Revenue/chart alone can be labels, not evidence of the spoken language.
  if (!/\b(?:hai|hei|hi|hello|open|show|explain|please|select|all|back|how|change|switch|use|display|buka|bukakan|tampilkan|jelaskan|tolong|pilih|semua|kembali|bagaimana|ubah|ganti|gunakan|lihat)\b/.test(s)) return fallback;
  return id > en ? 'id' : en > id ? 'en' : fallback;
}
export function rememberCoraLanguage(text: string): CoraLanguage {
  current = detectCoraLanguage(text); return current;
}
