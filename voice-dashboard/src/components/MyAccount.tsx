import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { managementCsrfHeaders } from '../management/managementCsrf';
import UserAvatarEditor from '../management/UserAvatarEditor';
import { Avatar } from '../dataStudio/OwnershipPicker';

const API_BASE =
  import.meta.env.VITE_VOICE_API_URL ||
  '/voice-api';

interface AccountUser {
  user_id: string;
  username: string;
  display_name: string;
  auth_method?: 'voice' | 'password';
}

interface VoiceProfile {
  voice_profile_id?: string;
  model_name?: string;
  model_version?: string;
  sample_count?: number;
  threshold?: number;
  is_active?: boolean;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

interface VoiceSample {
  blob: Blob;
  url: string;
  durationMs: number;
}

interface MyAccountProps {
  organization?: {
    name: string;
    role: string;
    changePassword?: (current:string, next:string)=>Promise<void>;
  };
  open: boolean;
  user: AccountUser | null;
  onClose: () => void;
  onPasswordChanged: () => void;
  embedded?: boolean;
  onBusyChange?: (busy: boolean) => void;
}

type AccountTab = 'security' | 'voice' | 'avatar';

const VOICE_PHRASES = [
  'Core Analytics, buka Daily Tracking.',
  'Tampilkan dashboard Company Performance.',
  'Core Analytics, tampilkan revenue hari ini.',
  'Buka informasi performa layanan.',
  'Core Analytics, kembali ke dashboard utama.',
];

function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      {open ? (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      ) : (
        <>
          <path d="M3 3l18 18" />
          <path d="M10.6 6.1A10.8 10.8 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.4 3.1" />
          <path d="M6.2 6.2C3.8 8 2.5 12 2.5 12s3.5 6 9.5 6c1.5 0 2.8-.4 4-1" />
        </>
      )}
    </svg>
  );
}

function UserIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5.5 20c.6-4 2.9-6.2 6.5-6.2s5.9 2.2 6.5 6.2" />
    </svg>
  );
}

function VoiceIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0M12 17v4M8.5 21h7" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v2.5" />
    </svg>
  );
}

function formatProfileDate(value?: string) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export default function MyAccount({
  organization,
  open,
  user,
  onClose,
  onPasswordChanged,
  embedded = false,
  onBusyChange,
}: MyAccountProps) {
  const [tab, setTab] = useState<AccountTab>('avatar');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');

  const [voicePassword, setVoicePassword] = useState('');
  const [showVoicePassword, setShowVoicePassword] = useState(false);
  const [voiceVerified, setVoiceVerified] = useState(false);
  const [voiceProfile, setVoiceProfile] = useState<VoiceProfile | null>(null);
  const [replacingVoice, setReplacingVoice] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [voiceMessage, setVoiceMessage] = useState('');
  const [samples, setSamples] = useState<VoiceSample[]>([]);
  const [recording, setRecording] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const recordStartedAtRef = useRef<number | null>(null);

  const currentPhrase = useMemo(
    () => VOICE_PHRASES[Math.min(samples.length, VOICE_PHRASES.length - 1)],
    [samples.length]
  );

  const revokeSamples = (items: VoiceSample[]) => {
    items.forEach((sample) => {
      try { URL.revokeObjectURL(sample.url); } catch {}
    });
  };

  const stopMedia = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state === 'recording') {
      try { recorder.stop(); } catch {}
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setRecording(false);
  };

  const resetVoice = () => {
    stopMedia();
    revokeSamples(samples);
    setSamples([]);
    setVoicePassword('');
    setShowVoicePassword(false);
    setReplacingVoice(false);
    setVoiceVerified(false);
    setVoiceProfile(null);
    setVoiceBusy(false);
    setVoiceError('');
    setVoiceMessage('');
  };

  const resetPassword = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowCurrent(false);
    setShowNew(false);
    setPasswordBusy(false);
    setPasswordError('');
    setPasswordSuccess('');
  };

  useEffect(() => {
    if (!open) {
      resetPassword();
      resetVoice();
      setTab('avatar');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => { onBusyChange?.(passwordBusy || voiceBusy || recording); }, [onBusyChange, passwordBusy, voiceBusy, recording]);

  useEffect(() => () => {
    stopMedia();
    revokeSamples(samples);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!open || !user || typeof document === 'undefined') return null;

  const close = () => {
    if (passwordBusy || voiceBusy || recording) return;
    onClose();
  };

  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (passwordBusy) return;

    if (!currentPassword) {
      setPasswordError('Password saat ini wajib diisi.');
      return;
    }
    if (!newPassword) {
      setPasswordError('Password baru wajib diisi.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Konfirmasi password baru tidak sama.');
      return;
    }
    if (organization && (newPassword.length < 12 || newPassword.length > 128)) {
      setPasswordError('Gunakan sandi baru sepanjang 12–128 karakter.');
      return;
    }

    setPasswordBusy(true);
    setPasswordError('');
    setPasswordSuccess('');

    try {
      if (organization) {
        if (!organization.changePassword) return;
        await organization.changePassword(currentPassword,newPassword);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setPasswordSuccess('Sandi akun PT berhasil diubah. Silakan masuk kembali.');
        window.setTimeout(onPasswordChanged, 900);
        return;
      }
      const response = await fetch(`${API_BASE}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: user.username,
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || 'Password gagal diubah.');
      }

      setPasswordSuccess('Password berhasil diubah. Session akan ditutup agar Anda login ulang.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');

      window.setTimeout(() => {
        try { localStorage.removeItem('core_authenticated_user'); } catch {}
        onPasswordChanged();
      }, 1000);
    } catch (error) {
      setPasswordError(error instanceof Error ? error.message : 'Password gagal diubah.');
    } finally {
      setPasswordBusy(false);
    }
  };

  const verifyVoiceIdentity = async (event: React.FormEvent) => {
    event.preventDefault();
    if (voiceBusy) return;
    if (!voicePassword) {
      setVoiceError('Password saat ini wajib diisi untuk mengelola voice profile.');
      return;
    }

    setVoiceBusy(true);
    setVoiceError('');
    setVoiceMessage('');

    try {
      const response = await fetch(`${API_BASE}/api/auth/voice-profile-self`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...managementCsrfHeaders() },
        body: JSON.stringify({
          username: user.username,
          current_password: voicePassword,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || 'Identity verification gagal.');
      }

      setVoiceVerified(true);
      setVoiceProfile(result.voice_profile ?? null);

      setVoiceMessage(
        result.voice_profile
          ? 'Identity verified. Voice profile aktif ditemukan.'
          : 'Identity verified. Anda dapat mendaftarkan voice profile baru.'
      );
    } catch (error) {
      setVoiceVerified(false);
      setVoiceProfile(null);
      setVoiceError(error instanceof Error ? error.message : 'Identity verification gagal.');
    } finally {
      setVoiceBusy(false);
    }
  };

  const startRecording = async () => {
    if (recording || voiceBusy || !voiceVerified || (voiceProfile && !replacingVoice) || samples.length >= 5) return;
    setVoiceError('');
    setVoiceMessage('');
    setVoiceBusy(true);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const mimeType = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
      ].find((value) => MediaRecorder.isTypeSupported(value)) || '';

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recordStartedAtRef.current = Date.now();

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onstop = () => {
        if (recorderRef.current !== recorder) return;
        const durationMs = recordStartedAtRef.current
          ? Date.now() - recordStartedAtRef.current
          : 0;
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        const url = URL.createObjectURL(blob);
        setSamples((previous) => [...previous, { blob, url, durationMs }]);
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        recordStartedAtRef.current = null;
        setRecording(false);
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);

      window.setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 8000);
    } catch (error) {
      setVoiceError(error instanceof Error ? error.message : 'Microphone tidak dapat digunakan.');
      stopMedia();
    } finally {
      setVoiceBusy(false);
    }
  };

  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state === 'recording') recorder.stop();
  };

  const deleteSample = (index: number) => {
    if (recording || voiceBusy) return;
    setSamples((previous) => {
      const target = previous[index];
      if (target) {
        try { URL.revokeObjectURL(target.url); } catch {}
      }
      return previous.filter((_, sampleIndex) => sampleIndex !== index);
    });
  };

  const enrollVoice = async () => {
    if (voiceBusy || !voiceVerified || (voiceProfile && !replacingVoice)) return;
    if (samples.length !== 5) {
      setVoiceError('Enrollment membutuhkan tepat 5 sample suara.');
      return;
    }

    setVoiceBusy(true);
    setVoiceError('');
    setVoiceMessage('Uploading and building biometric voice profile...');

    try {
      const form = new FormData();
      form.append('username', user.username);
      form.append('current_password', voicePassword);
      if (replacingVoice && voiceProfile?.voice_profile_id) {
        form.append('replace_profile_id', voiceProfile.voice_profile_id);
      }

      samples.forEach((sample, index) => {
        const extension = sample.blob.type.includes('mp4') ? 'm4a' : 'webm';
        form.append('samples', sample.blob, `sample_${String(index + 1).padStart(3, '0')}.${extension}`);
      });

      const response = await fetch(`${API_BASE}/api/auth/voice-enroll-self`, {
        method: 'POST',
        credentials: 'include',
        headers: managementCsrfHeaders(),
        body: form,
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        if (response.status === 401 || result.code === 'VOICE_PROFILE_CHANGED') resetVoice();
        throw new Error(result.message || 'Voice enrollment gagal.');
      }

      revokeSamples(samples);
      setSamples([]);
      setVoiceProfile(result.voice_profile ?? {
        voice_profile_id: result.voice_profile_id,
        sample_count: result.sample_count ?? 5,
        model_name: result.model_name,
        model_version: result.model_version,
        is_active: true,
      });
      setVoicePassword('');
      setReplacingVoice(false);
      setVoiceMessage(replacingVoice ? 'Voice profile berhasil diperbarui.' : 'Voice profile berhasil didaftarkan.');
    } catch (error) {
      setVoiceError(error instanceof Error ? error.message : 'Voice enrollment gagal.');
      setVoiceMessage('');
    } finally {
      setVoiceBusy(false);
    }
  };

  const modal = (
    <div className={embedded ? "my-account-embedded" : "my-account-overlay"} role={embedded ? undefined : "dialog"} aria-modal={embedded ? undefined : true} aria-label="My Account">
      {!embedded && <button type="button" className="my-account-backdrop" onClick={close} aria-label="Close My Account" />}

      <section className="my-account-shell is-refined-account">
        <header className="my-account-header">
          <div className="my-account-avatar"><Avatar id={user.user_id} name={user.display_name || user.username}/></div>
          <div className="my-account-identity">
            <div className="my-account-eyebrow">COREANALYTICS · MY ACCOUNT</div>
            <h2>{user.display_name || user.username}</h2>
            {organization?<div className="my-account-username" style={{overflowWrap:'anywhere',whiteSpace:'normal'}}>
              {user.username}<br/>{organization.name} · {organization.role}
            </div>:<div className="my-account-username">@{user.username} · {user.auth_method === 'voice' ? 'VOICE LOGIN' : 'PASSWORD LOGIN'}</div>}
          </div>
          {!embedded && <button type="button" className="my-account-close" onClick={close} disabled={passwordBusy || voiceBusy || recording}>×</button>}
        </header>

        <nav className="my-account-tabs" aria-label="My Account sections">
          <button type="button" className={tab === 'avatar' ? 'active' : ''} onClick={() => setTab('avatar')} disabled={passwordBusy || voiceBusy || recording} aria-current={tab === 'avatar' ? 'page' : undefined}>
            <UserIcon /><span>Profile</span>
          </button>
          {(!organization || organization.changePassword)&&<button type="button" className={tab === 'security' ? 'active' : ''} onClick={() => setTab('security')} disabled={passwordBusy || voiceBusy || recording} aria-current={tab === 'security' ? 'page' : undefined}>
            <LockIcon />
            <span>Account Security</span>
          </button>}
          {!organization&&<button type="button" className={tab === 'voice' ? 'active' : ''} onClick={() => setTab('voice')} disabled={passwordBusy || voiceBusy || recording} aria-current={tab === 'voice' ? 'page' : undefined}>
            <VoiceIcon />
            <span>Voice Identity</span>
          </button>}
        </nav>

        <div className="my-account-content">
          {tab === 'security' ? (
            <form className="my-account-panel" onSubmit={changePassword}>
              <div className="my-account-panel-intro"><div className="my-account-section-title">ACCOUNT SECURITY</div><h3>Ubah password</h3><p>{organization?'Gunakan 12–128 karakter. Setelah sandi akun PT berubah, Anda perlu masuk kembali.':'Gunakan password baru minimal 8 karakter, dengan huruf besar, huruf kecil, angka, dan karakter khusus.'}</p></div>

              <label className="my-account-field">
                <span>Current Password</span>
                <div className="my-account-input-wrap">
                  <input type={showCurrent ? 'text' : 'password'} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} disabled={passwordBusy} autoComplete="current-password" />
                  <button type="button" onClick={() => setShowCurrent((value) => !value)} aria-label={showCurrent ? 'Sembunyikan password saat ini' : 'Tampilkan password saat ini'}><EyeIcon open={showCurrent} /></button>
                </div>
              </label>

              <label className="my-account-field">
                <span>New Password</span>
                <div className="my-account-input-wrap">
                  <input type={showNew ? 'text' : 'password'} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} disabled={passwordBusy} autoComplete="new-password" />
                  <button type="button" onClick={() => setShowNew((value) => !value)} aria-label={showNew ? 'Sembunyikan password baru' : 'Tampilkan password baru'}><EyeIcon open={showNew} /></button>
                </div>
              </label>

              <label className="my-account-field">
                <span>Confirm New Password</span>
                <input type={showNew ? 'text' : 'password'} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} disabled={passwordBusy} autoComplete="new-password" />
              </label>

              {passwordError && <div className="my-account-alert error">{passwordError}</div>}
              {passwordSuccess && <div className="my-account-alert success">✓ {passwordSuccess}</div>}

              <div className="my-account-actions">
                <button type="button" className="secondary" onClick={close} disabled={passwordBusy}>Cancel</button>
                <button type="submit" className="primary" disabled={passwordBusy || Boolean(passwordSuccess)}>{passwordBusy ? 'Changing...' : 'Change Password'}</button>
              </div>
            </form>
          ) : tab === 'avatar' ? (
            <div className="my-account-panel"><div className="my-account-panel-intro"><div className="my-account-section-title">MY ACCOUNT</div><h3>Profile</h3><p>{organization?'Foto dan warna profil hanya berlaku di organisasi ini.':'Atur foto atau warna default untuk identitas Anda.'}</p>
              {organization&&!organization.changePassword&&<p>Kelola sandi dan identitas suara admin internal melalui My Account di Lobby utama.</p>}
            </div><UserAvatarEditor key={user.user_id} userId={user.user_id} variant="account" userName={user.display_name || user.username}/></div>
          ) : (
            <div className="my-account-panel">
              <div className="my-account-panel-intro"><div className="my-account-section-title">VOICE IDENTITY</div><h3>Identitas suara</h3><p>Verifikasi password untuk melihat atau mendaftarkan profil suara pada akun Anda.</p></div>

              {!voiceVerified ? (
                <form onSubmit={verifyVoiceIdentity} className="my-account-voice-verify">
                  <label className="my-account-field">
                    <span>Current Password</span>
                    <div className="my-account-input-wrap">
                      <input type={showVoicePassword ? 'text' : 'password'} value={voicePassword} onChange={(event) => setVoicePassword(event.target.value)} disabled={voiceBusy} autoComplete="current-password" />
                      <button type="button" onClick={() => setShowVoicePassword((value) => !value)} aria-label={showVoicePassword ? 'Sembunyikan password' : 'Tampilkan password'}><EyeIcon open={showVoicePassword} /></button>
                    </div>
                  </label>
                  <div className="my-account-actions compact">
                    <button type="submit" className="primary" disabled={voiceBusy}>{voiceBusy ? 'Verifying...' : 'Verify Identity'}</button>
                  </div>
                </form>
              ) : voiceProfile && !replacingVoice ? (
                <div className="my-account-voice-status enrolled">
                  <div className="my-account-status-orb">✓</div>
                  <div className="my-account-status-copy">
                    <strong>Voice Profile Enrolled</strong>
                    <span>Biometric identity is active for this account.</span>
                  </div>
                  <div className="my-account-profile-grid">
                    <div><span>Samples</span><strong>{String(voiceProfile.sample_count ?? '—')}</strong></div>
                    <div><span>Model</span><strong>{String(voiceProfile.model_name ?? '—')}</strong></div>
                    <div><span>Version</span><strong>{String(voiceProfile.model_version ?? '—')}</strong></div>
                    <div><span>Updated</span><strong>{formatProfileDate(String(voiceProfile.updated_at ?? voiceProfile.created_at ?? ''))}</strong></div>
                  </div>
                  <div className="my-account-actions">
                    <button type="button" className="primary" onClick={() => {
                      setVoiceError('');
                      setVoiceMessage('');
                      if (voicePassword) setReplacingVoice(true);
                      else setVoiceVerified(false);
                    }}>{voicePassword ? 'Re-enroll Voice' : 'Verify Password to Re-enroll'}</button>
                  </div>
                </div>
              ) : (
                <div className="my-account-enroll">
                  <div className="my-account-enroll-head">
                    <div>
                      <strong>{replacingVoice ? 'Re-enroll Voice' : 'New Voice Enrollment'}</strong>
                      <span>Record exactly 5 samples. Each sample stops automatically after 8 seconds.</span>
                    </div>
                    <div className="my-account-counter">{samples.length} / 5</div>
                  </div>

                  {samples.length < 5 && (
                    <div className="my-account-recorder">
                      <div className="my-account-phrase-label">SAMPLE {samples.length + 1}</div>
                      <div className="my-account-phrase">“{currentPhrase}”</div>
                      <button type="button" className={recording ? 'record stop' : 'record'} onClick={recording ? stopRecording : startRecording} disabled={voiceBusy}>
                        {recording ? '■ STOP RECORDING' : '● START RECORDING'}
                      </button>
                      <small>{recording ? 'Recording... speak naturally and clearly.' : 'Use a quiet room and keep a consistent microphone distance.'}</small>
                    </div>
                  )}

                  {samples.length > 0 && (
                    <div className="my-account-samples">
                      {samples.map((sample, index) => (
                        <div className="my-account-sample" key={`${sample.url}-${index}`}>
                          <span>{String(index + 1).padStart(2, '0')}</span>
                          <audio controls preload="metadata" src={sample.url} />
                          <small>{Math.max(0, Math.round(sample.durationMs / 100) / 10)}s</small>
                          <button type="button" onClick={() => deleteSample(index)} disabled={recording || voiceBusy}>×</button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="my-account-actions">
                    {replacingVoice && <button type="button" className="secondary" disabled={recording || voiceBusy} onClick={() => {
                      revokeSamples(samples);
                      setSamples([]);
                      setReplacingVoice(false);
                      setVoiceError('');
                      setVoiceMessage('');
                    }}>Cancel</button>}
                    <button type="button" className="secondary" onClick={() => { revokeSamples(samples); setSamples([]); }} disabled={recording || voiceBusy || samples.length === 0}>Clear Samples</button>
                    <button type="button" className="primary" onClick={enrollVoice} disabled={recording || voiceBusy || samples.length !== 5}>{voiceBusy ? 'Enrolling...' : replacingVoice ? 'Replace Voice Profile' : 'Enroll Voice Profile'}</button>
                  </div>
                </div>
              )}

              {voiceMessage && <div className="my-account-alert info">{voiceMessage}</div>}
              {voiceError && <div className="my-account-alert error">{voiceError}</div>}
            </div>
          )}
        </div>
      </section>
    </div>
  );

  return embedded ? modal : createPortal(modal, document.body);
}
