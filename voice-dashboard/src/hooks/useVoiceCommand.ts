import { coraLocale, rememberCoraLanguage } from '../voiceCommand/coraLanguage';
import { useState, useRef, useCallback, useEffect } from 'react';
import { selectCoraTranscript } from '../voiceCommand/specialArchive';

export type LocalVoiceCommands = { lang: string; receive: (transcript: string) => void };

interface UseVoiceCommandProps {
  localCommands?: LocalVoiceCommands;
  onStatusChange?: (status: string) => void;
  active?: boolean;
  suspended?: boolean;
}

// One recognizer per authenticated application session, not per dashboard.
export function useVoiceCommand({ onStatusChange, active = true, suspended = false, localCommands }: UseVoiceCommandProps = {}) {
  const [isListening, setIsListening] = useState(false);
  const [isEnabled, setIsEnabled] = useState(false);
  const recognitionRef = useRef<any>(null);
  const enabledRef = useRef(false);
  const pausedRef = useRef(false);
  const automaticRef = useRef(true);
  const activeRef = useRef(active);
  const suspendedRef = useRef(suspended);
  const permissionRef = useRef<PermissionStatus | undefined>(undefined);
  const retryAtRef = useRef(0);
  const failuresRef = useRef(0);
  const startingAtRef = useRef(0);
  const statusRef = useRef(onStatusChange);
  const localRef = useRef(localCommands);
  localRef.current = localCommands;
  activeRef.current = active;
  suspendedRef.current = suspended;
  statusRef.current = onStatusChange;

  const status = useCallback((value: string) => statusRef.current?.(value), []);
  const setEnabled = useCallback((value: boolean) => {
    enabledRef.current = value;
    setIsEnabled(value);
  }, []);
  const release = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    startingAtRef.current = 0;
    if (recognition) {
      recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null;
      try { recognition.abort(); } catch { /* Already stopped. */ }
    }
    setIsListening(false);
  }, []);
  const retry = useCallback(() => {
    failuresRef.current += 1;
    retryAtRef.current = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(failuresRef.current - 1, 5));
    release();
    status('reconnecting');
  }, [release, status]);

  const begin = useCallback(() => {
    if (!activeRef.current || suspendedRef.current || pausedRef.current || document.hidden || recognitionRef.current) return;
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) { setEnabled(false); automaticRef.current = false; status('unsupported'); return; }
    if (!window.isSecureContext) { setEnabled(false); automaticRef.current = false; status('not-allowed'); return; }
    if (window.speechSynthesis?.speaking) return;
    const recognition = new SpeechRecognition();
    const receiver = localRef.current;
    recognition.lang = receiver?.lang ?? coraLocale();
    recognition.interimResults = false;
    recognition.continuous = true;
    recognition.maxAlternatives = 5;
    recognition.onstart = () => {
      if (recognitionRef.current !== recognition || !activeRef.current || !enabledRef.current) return;
      startingAtRef.current = 0;
      setIsListening(true);
      status('listening');
    };
    recognition.onresult = (event: any) => {
      if (recognitionRef.current !== recognition || !activeRef.current || !enabledRef.current || pausedRef.current || suspendedRef.current || document.hidden || window.speechSynthesis?.speaking) return;
      failuresRef.current = 0;
      const results = event.results;
      for (let index = event.resultIndex ?? results.length - 1; index < results.length; index++) {
        if (recognitionRef.current !== recognition || pausedRef.current || suspendedRef.current || !enabledRef.current) break;
        const result = results[index];
        if (!result || !result[0] || result.isFinal === false) continue;
        const alternatives = Array.from(result as ArrayLike<{ transcript?: string }>).map(item => String(item?.transcript || '').trim()).filter(Boolean);
        const transcript = selectCoraTranscript(alternatives);
        if (transcript) {
          // Never pass a briefing question to navigation or archive verification.
          if (receiver !== localRef.current) return;
          if (receiver) {
            receiver.receive(transcript);
            continue;
          }
          rememberCoraLanguage(transcript);
          window.dispatchEvent(new CustomEvent('coa-voice-command', { detail: transcript }));
          if (recognitionRef.current === recognition && recognition.lang !== coraLocale()) {
            release(); retryAtRef.current = Date.now() + 500; status('reconnecting'); break;
          }
        }
      }
    };
    recognition.onerror = (event: any) => {
      if (recognitionRef.current !== recognition) return;
      const error = String(event.error || 'start-failed');
      if (['not-allowed', 'service-not-allowed', 'language-not-supported'].includes(error)) {
        release(); setEnabled(false); automaticRef.current = false; status(error); return;
      }
      if (error === 'no-speech') { release(); retryAtRef.current = Date.now() + 500; status('reconnecting'); return; }
      retry();
      if (error === 'audio-capture') status(error);
    };
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      release();
      retryAtRef.current = Date.now() + 500;
      status('reconnecting');
    };
    recognitionRef.current = recognition;
    startingAtRef.current = Date.now();
    status('starting');
    try { recognition.start(); } catch { retry(); }
  }, [release, retry, setEnabled, status]);

  const tick = useCallback(() => {
    if (!activeRef.current || suspendedRef.current || pausedRef.current || document.hidden) return;
    if (recognitionRef.current) {
      if (startingAtRef.current && Date.now() - startingAtRef.current > 10000) retry();
      return;
    }
    if (Date.now() < retryAtRef.current) return;
    if (!enabledRef.current) {
      if (!automaticRef.current) return;
      if (permissionRef.current?.state !== 'granted') return; // Never repeatedly prompt for permission.
      setEnabled(true);
    }
    begin();
  }, [begin, retry, setEnabled]);

  const startListening = useCallback(() => {
    if (!activeRef.current) return;
    automaticRef.current = true;
    pausedRef.current = false;
    failuresRef.current = 0;
    retryAtRef.current = 0;
    setEnabled(true);
    begin(); // User gesture: browser may request permission.
  }, [begin, setEnabled]);
  const pauseListening = useCallback(() => {
    pausedRef.current = true;
    release();
    if (enabledRef.current) status('paused');
  }, [release, status]);
  const resumeListening = useCallback(() => {
    pausedRef.current = false;
    retryAtRef.current = Date.now() + 500;
    // The session monitor resumes only if the user has not explicitly switched OFF.
    if (enabledRef.current) status('reconnecting');
  }, [status]);
  const stopListening = useCallback(() => {
    automaticRef.current = false;
    pausedRef.current = false;
    setEnabled(false);
    release();
    status('idle');
  }, [release, setEnabled, status]);
  const toggleListening = useCallback(() => {
    if (enabledRef.current) stopListening(); else startListening();
  }, [startListening, stopListening]);

  useEffect(() => {
    if (!active) { stopListening(); return; }
    automaticRef.current = true;
    failuresRef.current = 0;
    retryAtRef.current = Date.now() + 800; // Allow the login recorder to release the microphone.
    let disposed = false;
    let permission: PermissionStatus | undefined;
    const permissionChanged = () => {
      if (disposed) return;
      if (permission?.state !== 'granted') {
        release(); setEnabled(false);
        if (automaticRef.current) status(permission?.state === 'denied' ? 'not-allowed' : 'permission-required');
      } else tick();
    };
    const visibilityChanged = () => {
      if (document.hidden) { release(); if (enabledRef.current) status('paused'); }
      else tick();
    };
    if (!(window as any).SpeechRecognition && !(window as any).webkitSpeechRecognition) status('unsupported');
    else if (!window.isSecureContext) status('not-allowed');
    else {
      status('permission-required');
      navigator.permissions?.query({ name: 'microphone' as PermissionName }).then(result => {
        if (disposed) return;
        permission = result;
        permissionRef.current = result;
        result.addEventListener('change', permissionChanged);
        permissionChanged();
      }).catch(() => { /* Manual enable remains available. */ });
    }
    const timer = window.setInterval(tick, 500);
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('focus', tick);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      permission?.removeEventListener('change', permissionChanged);
      permissionRef.current = undefined;
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('focus', tick);
      release();
    };
  }, [active, release, setEnabled, status, stopListening, tick]);

  useEffect(() => {
    if (suspended) { release(); if (enabledRef.current) status('paused'); }
    else tick();
    return release;
  }, [suspended, localCommands, release, status, tick]);

  return { isListening, isEnabled, toggleListening, startListening, stopListening, pauseListening, resumeListening };
}
