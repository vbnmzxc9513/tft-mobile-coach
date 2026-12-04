import { useCallback, useEffect, useRef, useState } from 'react';
import { getOverlayApi } from '../lib/bridge';

interface SpeechRecognitionEventLike {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function useVoiceInput(onTranscript: (text: string) => void) {
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [interimText, setInterimText] = useState('');

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore stop errors during unmount
        }
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore stop errors during unmount
        }
        mediaRecorderRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const stopRecordingFallback = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    mediaRecorderRef.current = null;
  }, []);

  const startMediaFallback = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setIsListening(false);
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size < 400) return;
        setIsTranscribing(true);
        try {
          const buffer = await blob.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = '';
          for (let i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]);
          }
          const base64 = btoa(binary);
          const text = await getOverlayApi().transcribeAudio({
            audioBase64: base64,
            mimeType: 'audio/webm',
          });
          if (text) onTranscript(text);
        } catch (err) {
          setVoiceError(err instanceof Error ? err.message : '語音轉文字失敗');
        } finally {
          setIsTranscribing(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsListening(true);
      setVoiceError(null);
    } catch {
      setVoiceError('無法存取麥克風，請確認 Windows 麥克風權限。');
      setIsListening(false);
    }
  }, [onTranscript]);

  const toggleListening = useCallback(() => {
    setVoiceError(null);

    if (isListening) {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
      stopRecordingFallback();
      setIsListening(false);
      return;
    }

    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) {
      void startMediaFallback();
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.lang = 'zh-TW';
      rec.continuous = false;
      rec.interimResults = true;
      rec.onresult = (ev) => {
        let finalStr = '';
        let interim = '';
        for (let i = 0; i < ev.results.length; i += 1) {
          const res = ev.results[i];
          if (res.isFinal) finalStr += res[0].transcript;
          else interim += res[0].transcript;
        }
        setInterimText(interim);
        if (finalStr.trim()) {
          onTranscript(finalStr.trim());
          setInterimText('');
        }
      };
      rec.onerror = (ev) => {
        recognitionRef.current = null;
        setIsListening(false);
        setInterimText('');
        // Electron Chromium builds sometimes fail Web Speech network service; auto-fallback to MediaRecorder + Gemini.
        if (ev.error === 'network' || ev.error === 'service-not-allowed') {
          void startMediaFallback();
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          setVoiceError(`語音辨識錯誤：${ev.error}`);
        }
      };
      rec.onend = () => {
        recognitionRef.current = null;
        setIsListening(false);
        setInterimText('');
      };
      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
    } catch {
      void startMediaFallback();
    }
  }, [isListening, onTranscript, startMediaFallback, stopRecordingFallback]);

  return {
    isListening,
    isTranscribing,
    interimText,
    voiceError,
    toggleListening,
  };
}
