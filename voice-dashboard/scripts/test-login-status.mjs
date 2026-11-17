import assert from 'node:assert/strict';
import { localizeLoginStatus } from '../src/onboarding/loginStatus.ts';

assert.equal(localizeLoginStatus('Sistem siap. Pilih login suara atau login manual.', 'en'), 'System ready. Choose voice or manual login.');
assert.equal(localizeLoginStatus('System ready. Choose voice or manual login.', 'id'), 'Sistem siap. Pilih login suara atau login manual.');
assert.equal(localizeLoginStatus('Merekam pola suara biometrik...', 'en'), 'Recording your biometric voice sample...');
assert.equal(localizeLoginStatus('Identitas terverifikasi. Selamat datang Alex.', 'en'), 'Identity verified. Welcome Alex.');
assert.equal(localizeLoginStatus('Username or password is incorrect. 2 login attempts remaining.', 'id'), 'Username atau password salah. Sisa percobaan login: 2.');
assert.equal(localizeLoginStatus('An unknown service error', 'id'), 'An unknown service error');
console.log('Login status language switching passed.');
