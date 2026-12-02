import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isAppleMobile } from "../lib/device";
import { audioConstraints } from "../lib/media";
import { attachVoiceFilter, VOICE_FILTER_SAMPLE_RATE, type VoiceFilterStatus } from "../lib/voiceFilter";
import { createVoiceGate, type VoiceGate } from "../lib/voiceGate";
import type { InputMode } from "../types";

export type MicrophoneOptions = {
  inputDeviceId: string;
  setInputDeviceId: (deviceId: string) => void;
  inputVolume: number;
  inputSensitivity: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  voiceFilter: boolean;
  micEnabled: boolean;
  inputMode: InputMode;
  pttPressed: boolean;
  voiceChannel: string | null;
  afkChannelId?: string | null;
  serverMuted: boolean;
  serverDeafened: boolean;
  /** Always holds the room being joined or left, even between renders. */
  voiceChannelRef: RefObject<string | null>;
  /** Peer connections whose outgoing audio track is replaced when the device changes. */
  peersRef: RefObject<Map<string, RTCPeerConnection>>;
  setAudioSettingsError: (message: string) => void;
};

/**
 * The microphone for the call: capture, input gain, speech detection, the voice
 * filter and the voice activity gate, switching device mid-call, and recovering
 * after a phone suspends the capture. The track in `localAudioRef` is what peers send; it is only enabled
 * while the member should actually be heard, and in voice activity mode it is
 * silent while nobody is speaking.
 */
export function useMicrophone(options: MicrophoneOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const {
    inputVolume, inputSensitivity, voiceFilter, micEnabled, inputMode, pttPressed, voiceChannel, afkChannelId, serverMuted, serverDeafened,
  } = options;

  const [voiceDetected, setVoiceDetected] = useState(false);
  /** Bumped when the capture was replaced, so the track enabled state is applied again. */
  const [micPipelineVersion, setMicPipelineVersion] = useState(0);
  /** Changes whenever a capture is installed, so a transport that publishes the track can swap it. */
  const [microphoneVersion, setMicrophoneVersion] = useState(0);
  const localAudioRef = useRef<MediaStream | null>(null);
  const rawAudioRef = useRef<MediaStream | null>(null);
  const inputAudioContextRef = useRef<AudioContext | null>(null);
  const inputGainRef = useRef<GainNode | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const inputGateRef = useRef<VoiceGate | null>(null);
  /** Where the voice filter goes in the current capture; null where it cannot be used. */
  const inputFilterRouteRef = useRef<{ from: AudioNode; to: AudioNode } | null>(null);
  const detachFilterRef = useRef<() => void>(() => undefined);
  const [voiceFilterStatus, setVoiceFilterStatus] = useState<VoiceFilterStatus>("off");
  const voiceActivityFrameRef = useRef<number | null>(null);
  const recoverMicrophoneRef = useRef<() => Promise<boolean>>(async () => false);

  /**
   * `fallBackToDefault` opens the system's default microphone when the saved one is
   * gone: unplugged, or renamed by Windows after a driver update. The saved choice is
   * then forgotten, so the next call does not fail on it again.
   */
  const createInputPipeline = async (deviceId: string, fallBackToDefault = false) => {
    const { echoCancellation, noiseSuppression } = optionsRef.current;
    const capture = (id: string) => navigator.mediaDevices.getUserMedia({
      audio: audioConstraints(id, echoCancellation, noiseSuppression),
      video: false,
    });
    let rawStream: MediaStream;
    let usedDefault = false;
    try {
      rawStream = await capture(deviceId);
    } catch (error) {
      if (!fallBackToDefault || !deviceId || !isMissingDeviceError(error)) throw error;
      rawStream = await capture("");
      usedDefault = true;
      optionsRef.current.setInputDeviceId("");
    }
    let context = new AudioContext(isAppleMobile() ? undefined : { sampleRate: VOICE_FILTER_SAMPLE_RATE });
    let source: MediaStreamAudioSourceNode;
    try {
      source = context.createMediaStreamSource(rawStream);
    } catch {
      // Some browsers only accept the microphone at its own sample rate; the
      // voice filter is then unavailable.
      void context.close();
      context = new AudioContext();
      source = context.createMediaStreamSource(rawStream);
    }
    const gain = context.createGain();
    const analyser = context.createAnalyser();
    gain.gain.value = optionsRef.current.inputVolume / 100;
    analyser.fftSize = 256;
    source.connect(analyser);
    if (context.state === "suspended") await context.resume().catch(() => undefined);
    // Safari distorts a Web Audio destination track sent over WebRTC, so iOS
    // sends the microphone track directly; Web Audio only feeds the meter there.
    // That also means iOS has no voice filter and no voice activity gate.
    if (isAppleMobile()) return { rawStream, context, gain, analyser, gate: null, filterRoute: null, stream: rawStream, usedDefault };
    const destination = context.createMediaStreamDestination();
    const gate = await createVoiceGate(context, { sensitivity: optionsRef.current.inputSensitivity, gating: optionsRef.current.inputMode === "voice" });
    const entry = gate?.node ?? gain;
    source.connect(entry);
    gate?.node.connect(gain);
    gain.connect(destination);
    // The filter goes before the gate, so the gate judges the cleaned sound.
    return { rawStream, context, gain, analyser, gate, filterRoute: { from: source, to: entry }, stream: destination.stream, usedDefault };
  };

  const installInputPipeline = (pipeline: Awaited<ReturnType<typeof createInputPipeline>>) => {
    rawAudioRef.current?.getTracks().forEach((track) => track.stop());
    localAudioRef.current?.getTracks().forEach((track) => track.stop());
    detachFilterRef.current();
    inputGateRef.current?.stop();
    if (inputAudioContextRef.current) void inputAudioContextRef.current.close();
    rawAudioRef.current = pipeline.rawStream;
    localAudioRef.current = pipeline.stream;
    inputAudioContextRef.current = pipeline.context;
    inputGainRef.current = pipeline.gain;
    inputAnalyserRef.current = pipeline.analyser;
    inputGateRef.current = pipeline.gate;
    inputFilterRouteRef.current = pipeline.filterRoute;
    setMicrophoneVersion((version) => version + 1);
  };

  useEffect(() => {
    if (inputGainRef.current) inputGainRef.current.gain.value = inputVolume / 100;
  }, [inputVolume]);

  // Adds or removes the voice filter, also on a capture that was just installed.
  useEffect(() => {
    const route = inputFilterRouteRef.current;
    if (!voiceFilter || !route) {
      setVoiceFilterStatus("off");
      return;
    }
    const detach = attachVoiceFilter(route.from, route.to, setVoiceFilterStatus);
    detachFilterRef.current = detach;
    return detach;
  }, [microphoneVersion, voiceFilter]);

  // `microphoneVersion` re-applies the settings to a gate that was just installed.
  useEffect(() => {
    inputGateRef.current?.configure({ sensitivity: inputSensitivity, gating: inputMode === "voice" });
  }, [inputMode, inputSensitivity, microphoneVersion]);

  // Speech detection. With a gate, "speaking" is exactly when it is open. Without
  // one, the input counts as speaking for 260 ms after it last crossed the
  // sensitivity threshold.
  useEffect(() => {
    if (!voiceChannel) {
      setVoiceDetected(false);
      return;
    }
    const gate = inputGateRef.current;
    if (gate) {
      const unsubscribe = gate.subscribe(setVoiceDetected);
      return () => {
        unsubscribe();
        setVoiceDetected(false);
      };
    }
    const samples = new Uint8Array(256);
    let lastVoiceAt = 0;
    const measure = (time: number) => {
      const analyser = inputAnalyserRef.current;
      if (analyser) {
        analyser.getByteTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length);
        const threshold = .085 - (Math.min(100, Math.max(0, inputSensitivity)) * .00072);
        if (rms >= threshold) lastVoiceAt = time;
        setVoiceDetected(time - lastVoiceAt < 260);
      }
      voiceActivityFrameRef.current = requestAnimationFrame(measure);
    };
    voiceActivityFrameRef.current = requestAnimationFrame(measure);
    return () => {
      if (voiceActivityFrameRef.current !== null) cancelAnimationFrame(voiceActivityFrameRef.current);
      voiceActivityFrameRef.current = null;
      setVoiceDetected(false);
    };
  }, [inputSensitivity, microphoneVersion, voiceChannel]);

  // The outgoing track is only live while the member should be heard.
  useEffect(() => {
    const inAfkChannel = Boolean(voiceChannel && voiceChannel === afkChannelId);
    const shouldTransmit = !inAfkChannel && micEnabled && !serverMuted && !serverDeafened && (inputMode === "voice" || pttPressed);
    localAudioRef.current?.getAudioTracks().forEach((track) => { track.enabled = shouldTransmit; });
  }, [afkChannelId, inputMode, micEnabled, micPipelineVersion, pttPressed, serverDeafened, serverMuted, voiceChannel]);

  /**
   * Opens the microphone for a call; `enabled` is whether it starts out transmitting.
   * Resolves to true when the saved microphone was missing and the default one is used.
   */
  const startMicrophone = async (deviceId: string, enabled: boolean) => {
    const pipeline = await createInputPipeline(deviceId, true);
    pipeline.stream.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
    installInputPipeline(pipeline);
    return pipeline.usedDefault;
  };

  /** Stops the capture and forgets every audio node. */
  const releaseMicrophone = () => {
    localAudioRef.current?.getTracks().forEach((track) => track.stop());
    rawAudioRef.current?.getTracks().forEach((track) => track.stop());
    rawAudioRef.current = null;
    detachFilterRef.current();
    inputFilterRouteRef.current = null;
    setVoiceFilterStatus("off");
    inputGateRef.current?.stop();
    inputGateRef.current = null;
    if (inputAudioContextRef.current) void inputAudioContextRef.current.close();
    inputAudioContextRef.current = null;
    inputGainRef.current = null;
    inputAnalyserRef.current = null;
    localAudioRef.current = null;
  };

  /** Phones suspend or interrupt the mic's AudioContext; any gesture may bring it back. */
  const resumeInputContext = useCallback(() => {
    const inputContext = inputAudioContextRef.current;
    if (inputContext && inputContext.state !== "running") void inputContext.resume().catch(() => undefined);
  }, []);

  /** Switches microphone during a call, replacing the track every peer is already sending. */
  const changeInputDevice = async (deviceId: string) => {
    const { inputDeviceId, setInputDeviceId, micEnabled: enabled, inputMode: mode, pttPressed: pressed, peersRef, setAudioSettingsError } = optionsRef.current;
    const previous = inputDeviceId;
    setInputDeviceId(deviceId);
    if (!localAudioRef.current) return;
    try {
      const pipeline = await createInputPipeline(deviceId);
      const replacementTrack = pipeline.stream.getAudioTracks()[0];
      replacementTrack.enabled = enabled && (mode === "voice" || pressed);
      const oldTrack = localAudioRef.current.getAudioTracks()[0];
      await Promise.all([...(peersRef.current?.values() ?? [])].map(async (peer) => {
        const sender = peer.getSenders().find((candidate) => candidate.track?.id === oldTrack?.id || candidate.track?.kind === "audio");
        if (sender) await sender.replaceTrack(replacementTrack);
      }));
      installInputPipeline(pipeline);
    } catch {
      setInputDeviceId(previous);
      setAudioSettingsError("Não foi possível trocar o microfone durante a chamada.");
    }
  };

  // iOS ends or mutes the microphone capture while the app is in background.
  // Returns true when a fresh microphone track had to be installed.
  const recoverMicrophone = async () => {
    const { voiceChannelRef, inputDeviceId } = optionsRef.current;
    const current = rawAudioRef.current?.getAudioTracks()[0];
    if (!voiceChannelRef.current || !localAudioRef.current) return false;
    if (current?.readyState === "live" && current.muted) {
      // Give the system a moment to hand the microphone back by itself.
      await new Promise((resolve) => window.setTimeout(resolve, 1500));
    }
    if (current?.readyState === "live" && !current.muted) return false;
    const pipeline = await createInputPipeline(inputDeviceId, true);
    pipeline.stream.getAudioTracks().forEach((track) => { track.enabled = false; });
    installInputPipeline(pipeline);
    setMicPipelineVersion((version) => version + 1);
    return true;
  };
  recoverMicrophoneRef.current = recoverMicrophone;

  return {
    voiceDetected,
    voiceFilterStatus,
    microphoneVersion,
    localAudioRef,
    rawAudioRef,
    inputAudioContextRef,
    recoverMicrophoneRef,
    startMicrophone,
    releaseMicrophone,
    resumeInputContext,
    changeInputDevice,
  };
}

/** The chosen microphone no longer exists (or no microphone at all, for NotFoundError). */
export function isMissingDeviceError(error: unknown) {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "OverconstrainedError" || name === "NotFoundError";
}

/** What to tell someone whose microphone could not be opened to join a voice channel. */
export function microphoneJoinError(error: unknown) {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Nenhum microfone encontrado. Conecte um microfone e tente entrar na sala de voz de novo.";
  if (name === "NotReadableError") return "O microfone está em uso por outro programa ou travou. Feche o outro programa ou reconecte o microfone e tente de novo.";
  return "Libere o microfone no navegador para entrar na sala de voz.";
}
