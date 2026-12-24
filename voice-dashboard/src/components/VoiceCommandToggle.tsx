import { Mic, MicOff } from 'lucide-react';
import type { CoraVoiceState } from '../theme/orbState';
import { createContext, useContext } from 'react';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import './voice-command-toggle.css';

export const VoiceControlContext = createContext<{ isListening: boolean; isEnabled: boolean; toggleListening: () => void; status: string; coraWake: CoraVoiceState } | null>(null);

export default function VoiceCommandToggle({ compact = false }: { compact?: boolean }) {
  const voice = useContext(VoiceControlContext);
  const { language } = useSpotlightLanguage();
  if (!voice) return null;
  const label = language === 'id'
    ? `Perintah suara ${voice.isEnabled ? 'aktif' : 'nonaktif'}`
    : `Voice commands ${voice.isEnabled ? 'on' : 'off'}`;
  const errors: Record<string, [string, string]> = {
    'permission-required': ['Aktifkan izin mikrofon untuk standby otomatis.', 'Enable microphone permission for automatic standby.'],
    'language-not-supported': ['Bahasa pengenalan suara tidak didukung.', 'Recognition language is not supported.'],
    unsupported: ['Browser tidak mendukung pengenalan suara.', 'Speech recognition is not supported by this browser.'],
    'not-allowed': ['Izin mikrofon ditolak. Periksa izin browser.', 'Microphone access denied. Check browser permissions.'],
    'service-not-allowed': ['Layanan pengenalan suara ditolak oleh browser.', 'Speech recognition service was denied by the browser.'],
    'audio-capture': ['Mikrofon tidak ditemukan atau tidak dapat digunakan.', 'Microphone unavailable or not found.'],
    'start-failed': ['Pengenalan suara gagal dimulai. Coba lagi.', 'Speech recognition could not start. Try again.'],
  };
  const error = errors[voice.status]?.[language === 'id' ? 0 : 1];
  const listeningStatus = voice.status === 'reconnecting' ? (language === 'id' ? 'Menyambungkan ulang…' : 'Reconnecting…') : voice.status === 'starting' ? (language === 'id' ? 'Menyiapkan mikrofon…' : 'Starting microphone…') : voice.status === 'paused' ? (language === 'id' ? 'Dijeda sementara' : 'Temporarily paused') : '';
  const coraStatus = voice.coraWake === 'success' ? (language === 'id' ? 'Perintah berhasil.' : 'Command completed.') : voice.coraWake === 'preparing' ? (language === 'id' ? 'Menyiapkan CORA…' : 'Preparing CORA…') : voice.coraWake === 'listening' ? (language === 'id' ? 'Cora mendengarkan…' : 'Cora is listening…') : voice.coraWake === 'verifying' ? (language === 'id' ? 'Memeriksa suara…' : 'Checking voice…') : voice.coraWake === 'backend-outdated' ? (language === 'id' ? 'Backend belum diperbarui. Restart backend lalu coba lagi.' : 'Backend is not updated. Restart it and try again.') : voice.coraWake === 'verification-error' ? (language === 'id' ? 'Verifikasi suara tidak tersedia.' : 'Voice verification unavailable.') : voice.coraWake === 'denied' ? (language === 'id' ? 'Anda tidak memiliki akses ke arsip ini.' : 'You do not have access to this archive.') : voice.coraWake === 'not-found' ? (language === 'id' ? 'Data arsip tidak ditemukan.' : 'Archive not found.') : '';
  return <><button type="button" data-tour="voice-activation-toggle" className={`voice-header-toggle${voice.isListening ? ' is-active' : ''}`}
    onClick={voice.toggleListening} aria-pressed={voice.isEnabled} aria-label={label}
    title={compact ? [label, error || coraStatus || listeningStatus].filter(Boolean).join(' · ') : label}>
    {compact ? (voice.isEnabled ? <Mic size={17}/> : <MicOff size={17}/>) : <>
      <span className="voice-header-indicator" aria-hidden="true" />
      <span>{label}</span>
    </>}
  </button>{(!compact || (!error && !coraStatus)) && listeningStatus && <span className="voice-header-cora-status" role="status">{listeningStatus}</span>}{error && <span className="voice-header-error" role="alert">{error}</span>}{(!compact || !error) && coraStatus && <span className="voice-header-cora-status" role="status">{coraStatus}</span>}</>;
}

export function PopupVoiceToggle() {
  return <span className="popup-mic"><VoiceCommandToggle compact /></span>;
}
