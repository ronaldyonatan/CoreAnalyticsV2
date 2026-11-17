import { useState, useRef, useCallback, useEffect } from 'react';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { selectCoraTranscript } from '../voiceCommand/specialArchive';

interface UseVoiceCommandProps {
  onStatusChange?: (status: string) => void;
}

export function useVoiceCommand({ onStatusChange }: UseVoiceCommandProps = {}) {
  const { language } = useSpotlightLanguage();
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);
  const shouldListenRef = useRef<boolean>(false);
  const enabledRef = useRef<boolean>(false);
  const onStatusChangeRef = useRef(onStatusChange);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const startListening = useCallback(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      enabledRef.current = false;
      onStatusChangeRef.current?.('unsupported');
      return;
    }

    if (recognitionRef.current) {
      recognitionRef.current.onend = null;
      recognitionRef.current.onstart = null;
      try { recognitionRef.current.abort(); } catch (e) {}
    }

    const recognition = new SpeechRecognition();
    recognition.lang = language === 'id' ? 'id-ID' : 'en-US';
    recognition.interimResults = false;
    recognition.continuous = true;
    recognition.maxAlternatives = 5;

    recognition.onstart = () => {
      if (recognitionRef.current !== recognition || !shouldListenRef.current) return;
      setIsListening(true);
      onStatusChangeRef.current?.('listening');
    };

    recognition.onresult = (event: any) => {
      if (recognitionRef.current !== recognition || !shouldListenRef.current) return;
      const results = event.results;
      for (let index = event.resultIndex ?? results.length - 1; index < results.length; index++) {
        const result = results[index];
        if (!result || !result[0] || result.isFinal === false) continue;
        const alternatives = Array.from(result as ArrayLike<{ transcript?: string }>)
          .map(item => String(item?.transcript || '').trim()).filter(Boolean);
        const transcript = selectCoraTranscript(alternatives);
        if (!transcript) continue;

        // Hanya pancarkan via CustomEvent agar tidak terjadi eksekusi ganda
        window.dispatchEvent(new CustomEvent('coa-voice-command', { detail: transcript }));
      }
    };

    recognition.onerror = (event: any) => {
      if (recognitionRef.current !== recognition) return;
      if (event.error === 'aborted' && !shouldListenRef.current) return;
      console.error('🎤 Speech Recognition Error:', event.error);
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'audio-capture') {
        shouldListenRef.current = false;
        enabledRef.current = false;
        setIsListening(false);
        onStatusChangeRef.current?.(event.error);
      }
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      if (shouldListenRef.current) {
        try {
          recognition.start();
        } catch (e) {}
      } else {
        setIsListening(false);
      }
    };

    recognitionRef.current = recognition;

    try {
      enabledRef.current = true;
      shouldListenRef.current = true;
      recognition.start();
    } catch (e) { enabledRef.current = false; shouldListenRef.current = false; setIsListening(false); onStatusChangeRef.current?.('start-failed'); }
  }, [language]);

  // Keep the user's enabled preference while the microphone is temporarily
  // released for speaker verification or CORA's response.
  const pauseListening = useCallback(() => {
    shouldListenRef.current = false;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onend = null;
      recognition.onstart = null;
      try { recognition.abort(); } catch (e) {}
    }
  }, []);

  const resumeListening = useCallback(() => {
    if (enabledRef.current && !recognitionRef.current) startListening();
  }, [startListening]);

  const stopListening = useCallback(() => {
    enabledRef.current = false;
    pauseListening();
    setIsListening(false);
    onStatusChangeRef.current?.('idle');
  }, [pauseListening]);

  useEffect(() => {
    if (!shouldListenRef.current) return;
    shouldListenRef.current = false;
    try { if (recognitionRef.current) { recognitionRef.current.onend = null; recognitionRef.current.abort(); } } catch (e) {}
    startListening();
  }, [language, startListening]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  useEffect(() => {
    return () => {
      shouldListenRef.current = false;
      enabledRef.current = false;
      if (recognitionRef.current) {
        try { recognitionRef.current.abort(); } catch (e) {}
      }
    };
  }, []);

  return {
    isListening,
    toggleListening,
    startListening,
    stopListening,
    pauseListening,
    resumeListening,
  };
}
