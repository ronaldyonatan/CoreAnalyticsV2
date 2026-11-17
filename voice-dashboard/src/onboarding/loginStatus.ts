import type { SpotlightLanguage } from './spotlightLanguage';

// Keep both forms together so a language switch also updates an existing status.
const MESSAGES: [string, string][] = [
  ['Sistem siap. Pilih login suara atau login manual.', 'System ready. Choose voice or manual login.'],
  ['Login suara siap digunakan.', 'Voice login is ready.'],
  ['Login manual siap digunakan.', 'Manual login is ready.'],
  ['Membuka Core Analytics...', 'Opening Core Analytics...'],
  ['Portal siap. Membuka Core Analytics...', 'Portal ready. Opening Core Analytics...'],
  ['Merekam pola suara biometrik...', 'Recording your biometric voice sample...'],
  ['Perekaman suara gagal.', 'Voice recording failed.'],
  ['Tidak ada suara yang tertangkap.', 'No audio was recorded.'],
  ['Mencocokkan identitas suara...', 'Matching your voice identity...'],
  ['Beberapa profil suara terlalu mirip. Identitas belum dapat dipastikan.', 'Voice profiles are too similar to confirm your identity.'],
  ['Kualitas suara kurang baik. Silakan coba lagi.', 'The audio quality was insufficient. Please try again.'],
  ['Suara belum dikenali.', 'Your voice was not recognized.'],
  ['Autentikasi suara gagal.', 'Voice authentication failed.'],
  ['Layanan suara tidak tersedia. Silakan gunakan login manual.', 'The voice service is unavailable. Please use manual login.'],
  ['Silakan bicara secara natural selama empat detik...', 'Please speak naturally for four seconds...'],
  ['Mikrofon tidak dapat diakses.', 'The microphone could not be accessed.'],
  ['Pengenalan suara tidak didukung oleh browser ini.', 'This browser does not support speech recognition.'],
  ['Waktu mendengarkan selesai. Silakan coba lagi.', 'Listening timed out. Please try again.'],
  ['Cora aktif. Memulai verifikasi suara...', 'Cora is active. Starting voice verification...'],
  ['Saya mendengarkan. Ucapkan "Hey Cora" atau langsung tanyakan kondisi JEC.', 'Listening. Say "Hey Cora" or ask about JEC.'],
  ['Saya belum mendengar kata panggil Cora. Silakan coba lagi.', 'I did not hear Cora. Please try again.'],
  ['Tidak ada suara yang terdeteksi. Silakan coba lagi.', 'No speech detected. Please try again.'],
  ['Pengenalan suara berhenti. Silakan coba lagi.', 'Voice recognition stopped. Please try again.'],
  ['Tidak ada perintah suara yang terdeteksi. Silakan coba lagi.', 'No voice command was detected. Please try again.'],
  ['Username wajib diisi.', 'Username is required.'],
  ['Password wajib diisi.', 'Password is required.'],
  ['Memvalidasi kredensial...', 'Validating secure credentials...'],
  ['Akun terkunci setelah 3 kali gagal login. Hubungi administrator untuk membuka akun.', 'Account locked after 3 failed login attempts. Please contact an administrator to unlock the account.'],
  ['Akun ini tidak aktif. Hubungi administrator.', 'This account is inactive. Please contact an administrator.'],
  ['Username atau password salah.', 'Username or password is incorrect.'],
  ['Autentikasi manual gagal.', 'Manual authentication failed.'],
  ['Layanan autentikasi tidak tersedia. Silakan coba lagi.', 'Authentication service is unavailable. Please try again.'],
  ['Pemulihan password siap. Masukkan username atau email terdaftar.', 'Password recovery ready. Enter your username or registered email.'],
  ['Username atau email wajib diisi.', 'Username or email is required.'],
  ['Meminta kode verifikasi...', 'Requesting secure verification code...'],
  ['Kode verifikasi tidak dapat dikirim.', 'Verification code could not be sent.'],
  ['Jika akun terdaftar dan memenuhi syarat, kode verifikasi 6 digit telah dikirim.', 'If the account is registered and eligible, a 6-digit verification code has been sent.'],
  ['Layanan pemulihan password tidak tersedia. Silakan coba lagi.', 'Password recovery service is unavailable. Please try again.'],
  ['Masukkan 6 digit verification code.', 'Enter the 6-digit verification code.'],
  ['Memverifikasi kode pemulihan...', 'Verifying recovery code...'],
  ['Kode verifikasi tidak valid atau telah kedaluwarsa.', 'Verification code is invalid or expired.'],
  ['Identitas terverifikasi. Buat kata sandi baru yang aman.', 'Identity verified. Create a secure new password.'],
  ['Layanan verifikasi tidak tersedia. Silakan coba lagi.', 'Verification service is unavailable. Please try again.'],
  ['Sesi pemulihan kedaluwarsa. Minta kode verifikasi baru.', 'Recovery session expired. Request a new verification code.'],
  ['Konfirmasi password baru tidak sama.', 'The new passwords do not match.'],
  ['Memperbarui kredensial...', 'Updating secure credential...'],
  ['Password tidak dapat direset.', 'Password could not be reset.'],
  ['Password diperbarui. Silakan login dengan password baru Anda.', 'Password updated. Please sign in with your new password.'],
  ['Tidak ada perintah lanjutan. Membuka halaman utama.', 'No follow-up command. Opening the home page.'],
  ['Pengenalan suara berhenti. Membuka halaman utama.', 'Voice recognition stopped. Opening the home page.'],
  ['Saya mendengarkan. Contoh: "Bagaimana kabar JEC hari ini?"', 'Listening. For example: "How is JEC doing today?"'],
];

export function localizeLoginStatus(message: string, language: SpotlightLanguage): string {
  const match = MESSAGES.find(([id, en]) => message === id || message === en);
  if (match) return match[language === 'id' ? 0 : 1];
  const verifiedId = /^Identitas terverifikasi\. Selamat datang (.+)\.$/.exec(message);
  if (verifiedId && language === 'en') return `Identity verified. Welcome ${verifiedId[1]}.`;
  const verifiedEn = /^Identity verified\. Welcome (.+)\.$/.exec(message);
  if (verifiedEn && language === 'id') return `Identitas terverifikasi. Selamat datang ${verifiedEn[1]}.`;
  const attempts = /^Username or password is incorrect\. (\d+) login attempts? remaining\.$/.exec(message);
  if (attempts && language === 'id') return `Username atau password salah. Sisa percobaan login: ${attempts[1]}.`;
  return message;
}
