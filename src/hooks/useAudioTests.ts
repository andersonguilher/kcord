import { useCallback, useEffect, useRef, useState } from "react";
import { isAppleMobile } from "../lib/device";
import { audioConstraints } from "../lib/media";
import { attachVoiceFilter, VOICE_FILTER_SAMPLE_RATE, type VoiceFilterStatus } from "../lib/voiceFilter";
import { createVoiceGate, type VoiceGate } from "../lib/voiceGate";
import type { InputMode, SinkAudioElement } from "../types";

type AudioTestOptions = {
  inputDeviceId: string;
  outputDeviceId: string;
  inputVolume: number;
  inputSensitivity: number;
  inputMode: InputMode;
  voiceFilter: boolean;
  outputVolume: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  refreshAudioDevices: () => Promise<void>;
  setAudioSettingsError: (message: string) => void;
};

/** The Settings > Voice microphone monitor (with level meter) and the output test tone. */
export function useAudioTests({
  inputDeviceId,
  outputDeviceId,
  inputVolume,
  inputSensitivity,
  inputMode,
  voiceFilter,
  outputVolume,
  echoCancellation,
  noiseSuppression,
  refreshAudioDevices,
  setAudioSettingsError,
}: AudioTestOptions) {
  const [testingMicrophone, setTestingMicrophone] = useState(false);
  // The mic test plays back through the voice filter, the voice activity gate and
  // the same chain as call voices (owner equalizer and leveling), so you hear
  // yourself as the others hear you.
  const [microphoneTestStream, setMicrophoneTestStream] = useState<MediaStream | null>(null);
  const [testingOutput, setTestingOutput] = useState(false);
  const [microphoneLevel, setMicrophoneLevel] = useState(0);
  const microphoneTestStreamRef = useRef<MediaStream | null>(null);
  const microphoneTestContextRef = useRef<AudioContext | null>(null);
  const microphoneTestFrameRef = useRef<number | null>(null);
  const microphoneTestGateRef = useRef<VoiceGate | null>(null);
  const microphoneTestRouteRef = useRef<{ from: AudioNode; to: AudioNode } | null>(null);
  const detachTestFilterRef = useRef<() => void>(() => undefined);
  const [testFilterStatus, setTestFilterStatus] = useState<VoiceFilterStatus>("off");

  const stopMicrophoneTest = useCallback(() => {
    if (microphoneTestFrameRef.current !== null) cancelAnimationFrame(microphoneTestFrameRef.current);
    microphoneTestFrameRef.current = null;
    microphoneTestStreamRef.current?.getTracks().forEach((track) => track.stop());
    microphoneTestStreamRef.current = null;
    detachTestFilterRef.current();
    microphoneTestRouteRef.current = null;
    microphoneTestGateRef.current?.stop();
    microphoneTestGateRef.current = null;
    if (microphoneTestContextRef.current) void microphoneTestContextRef.current.close();
    microphoneTestContextRef.current = null;
    setTestingMicrophone(false);
    setMicrophoneTestStream(null);
    setMicrophoneLevel(0);
  }, []);

  useEffect(() => () => stopMicrophoneTest(), [stopMicrophoneTest]);

  // The filter can be switched on and off while listening, to compare.
  useEffect(() => {
    const route = microphoneTestRouteRef.current;
    if (!testingMicrophone || !voiceFilter || !route) {
      setTestFilterStatus("off");
      return;
    }
    const detach = attachVoiceFilter(route.from, route.to, setTestFilterStatus);
    detachTestFilterRef.current = detach;
    return detach;
  }, [testingMicrophone, voiceFilter]);

  // The sensitivity slider can be tuned while listening.
  useEffect(() => {
    microphoneTestGateRef.current?.configure({ sensitivity: inputSensitivity, gating: inputMode === "voice" });
  }, [inputMode, inputSensitivity]);

  const toggleMicrophoneTest = async () => {
    if (testingMicrophone) {
      stopMicrophoneTest();
      return;
    }
    setAudioSettingsError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints(inputDeviceId, echoCancellation, noiseSuppression),
        video: false,
      });
      const context = new AudioContext(isAppleMobile() ? undefined : { sampleRate: VOICE_FILTER_SAMPLE_RATE });
      const analyser = context.createAnalyser();
      const inputGain = context.createGain();
      const monitorDestination = context.createMediaStreamDestination();
      analyser.fftSize = 256;
      inputGain.gain.value = inputVolume / 100;
      const source = context.createMediaStreamSource(stream);
      source.connect(inputGain);
      inputGain.connect(analyser);
      microphoneTestStreamRef.current = stream;
      microphoneTestContextRef.current = context;
      if (context.state === "suspended") await context.resume();
      const gate = isAppleMobile() ? null : await createVoiceGate(context, { sensitivity: inputSensitivity, gating: inputMode === "voice" });
      // The test was stopped while it was still starting.
      if (microphoneTestContextRef.current !== context) return;
      microphoneTestGateRef.current = gate;
      if (isAppleMobile()) {
        inputGain.connect(monitorDestination);
      } else {
        // The meter keeps showing the whole input; only what you hear is processed.
        const monitorGain = context.createGain();
        monitorGain.gain.value = inputVolume / 100;
        const entry = gate?.node ?? monitorGain;
        source.connect(entry);
        gate?.node.connect(monitorGain);
        monitorGain.connect(monitorDestination);
        microphoneTestRouteRef.current = { from: source, to: entry };
      }
      setMicrophoneTestStream(monitorDestination.stream);
      const samples = new Uint8Array(analyser.fftSize);
      setTestingMicrophone(true);
      const measure = () => {
        analyser.getByteTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length);
        setMicrophoneLevel(Math.min(100, Math.round(rms * 320)));
        microphoneTestFrameRef.current = requestAnimationFrame(measure);
      };
      measure();
      await refreshAudioDevices();
    } catch {
      stopMicrophoneTest();
      setAudioSettingsError("Não foi possível monitorar o microfone na saída selecionada.");
    }
  };

  const testOutput = async () => {
    setTestingOutput(true);
    setAudioSettingsError("");
    try {
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const destination = context.createMediaStreamDestination();
      const audio = new Audio() as SinkAudioElement;
      audio.volume = outputVolume / 100;
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(520, context.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(780, context.currentTime + .55);
      gain.gain.setValueAtTime(.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(.12, context.currentTime + .04);
      gain.gain.exponentialRampToValueAtTime(.0001, context.currentTime + .7);
      oscillator.connect(gain).connect(destination);
      audio.srcObject = destination.stream;
      if (outputDeviceId && audio.setSinkId) await audio.setSinkId(outputDeviceId);
      await audio.play();
      oscillator.start();
      oscillator.stop(context.currentTime + .72);
      await new Promise((resolve) => window.setTimeout(resolve, 850));
      audio.pause();
      destination.stream.getTracks().forEach((track) => track.stop());
      await context.close();
    } catch {
      setAudioSettingsError("Não foi possível reproduzir o teste no dispositivo selecionado.");
    } finally {
      setTestingOutput(false);
    }
  };

  return {
    testingMicrophone,
    testFilterStatus,
    microphoneTestStream,
    testingOutput,
    microphoneLevel,
    toggleMicrophoneTest,
    testOutput,
    stopMicrophoneTest,
    microphoneTestStreamRef,
  };
}
