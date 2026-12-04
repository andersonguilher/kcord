import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import { VOICE_SAMPLE_SECONDS, type VoiceSampleStatus } from "../../shared/voice-sample";
import { createVoiceSampleRecorder, encodeVoiceSampleWav, type VoiceSampleRecorder } from "../lib/voiceSample";

type VoiceSampleOptions = {
  /** Only members signed in with Discord can donate a sample. */
  authenticated: boolean;
  /** The voice room the member is in, or null. */
  voiceChannel: string | null;
  inAfkChannel: boolean;
  /** The stream peers receive; replaced when `microphoneVersion` changes. */
  localAudioRef: MutableRefObject<MediaStream | null>;
  microphoneVersion: number;
  /** True while the member is being heard and is speaking. */
  speaking: boolean;
};

/**
 * How long the indicator stays after the member stops speaking, so it does not
 * blink between words and its link can be clicked.
 */
export const VOICE_SAMPLE_INDICATOR_LINGER_MS = 3000;

export type VoiceSamplePhase = "idle" | "recording" | "uploading" | "saved" | "error";

/**
 * The voice sample donated to the SkyHub project: asks once for consent, then
 * collects only the moments the member speaks in calls until they add up to a
 * minute, and sends them joined as one WAV. Phrases are kept in memory, so they
 * add up across calls and channels until the app is closed.
 */
export function useVoiceSample({ authenticated, voiceChannel, inAfkChannel, localAudioRef, microphoneVersion, speaking }: VoiceSampleOptions) {
  const [status, setStatus] = useState<VoiceSampleStatus | null>(null);
  const [collectedSeconds, setCollectedSeconds] = useState(0);
  const [phase, setPhase] = useState<VoiceSamplePhase>("idle");
  const [error, setError] = useState<string | null>(null);
  /** A recorder is attached to the current capture. */
  const [recorderReady, setRecorderReady] = useState(false);
  const phrasesRef = useRef<Float32Array[]>([]);
  const sampleRateRef = useRef(0);
  const recorderRef = useRef<VoiceSampleRecorder | null>(null);
  const uploadingRef = useRef(false);
  const speakingRef = useRef(speaking);
  speakingRef.current = speaking;

  useEffect(() => {
    if (!authenticated) {
      setStatus(null);
      return;
    }
    let active = true;
    void fetch("/api/voice-sample", { cache: "no-store", credentials: "same-origin" })
      .then((response) => response.ok ? response.json() as Promise<VoiceSampleStatus> : null)
      .then((result) => { if (active && result) setStatus(result); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [authenticated]);

  const resetCollection = useCallback(() => {
    phrasesRef.current = [];
    sampleRateRef.current = 0;
    setCollectedSeconds(0);
  }, []);

  const upload = useCallback(async () => {
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    setPhase("uploading");
    setError(null);
    try {
      const wav = encodeVoiceSampleWav(phrasesRef.current, sampleRateRef.current);
      const response = await fetch("/api/voice-sample", { method: "PUT", body: wav, headers: { "Content-Type": "audio/wav" }, credentials: "same-origin" });
      const result = await response.json().catch(() => null) as (VoiceSampleStatus & { error?: string }) | null;
      if (!response.ok || !result) throw new Error(result?.error || "Não foi possível enviar a amostra de voz.");
      setStatus(result);
      resetCollection();
      setPhase("saved");
    } catch (uploadError) {
      // The phrases stay in memory; the next phrase spoken retries the upload.
      setError(uploadError instanceof Error ? uploadError.message : "Não foi possível enviar a amostra de voz.");
      setPhase("error");
    } finally {
      uploadingRef.current = false;
    }
  }, [resetCollection]);

  const recording = Boolean(status?.consent === "accepted" && status.seconds === null && voiceChannel && !inAfkChannel);

  // One recorder per microphone capture while the member is in a call and still owes a sample.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new capture (`microphoneVersion`) replaces the stream in `localAudioRef`.
  useEffect(() => {
    const stream = localAudioRef.current;
    if (!recording || !stream) return;
    let cancelled = false;
    void createVoiceSampleRecorder(stream, (phrase) => {
      phrasesRef.current.push(phrase);
      const seconds = phrasesRef.current.reduce((total, part) => total + part.length, 0) / sampleRateRef.current;
      setCollectedSeconds(seconds);
      if (seconds >= VOICE_SAMPLE_SECONDS) void upload();
    }).then((recorder) => {
      if (!recorder) return;
      if (cancelled) {
        recorder.stop();
        return;
      }
      // Phrases at another rate cannot share one file; start over at the new rate.
      if (sampleRateRef.current && sampleRateRef.current !== recorder.sampleRate) resetCollection();
      sampleRateRef.current = recorder.sampleRate;
      recorderRef.current = recorder;
      recorder.setCapturing(speakingRef.current);
      setRecorderReady(true);
      setPhase((current) => current === "error" ? current : "recording");
    });
    return () => {
      cancelled = true;
      recorderRef.current?.stop();
      recorderRef.current = null;
      setRecorderReady(false);
      setPhase((current) => current === "recording" ? "idle" : current);
    };
  }, [localAudioRef, microphoneVersion, recording, resetCollection, upload]);

  useEffect(() => {
    recorderRef.current?.setCapturing(speaking);
  }, [speaking]);

  // Audio is being kept right now: the member is heard, speaking and still owes a sample.
  const capturing = recorderReady && recording && speaking;
  const [indicatorVisible, setIndicatorVisible] = useState(false);
  useEffect(() => {
    if (capturing) {
      setIndicatorVisible(true);
      return;
    }
    if (!recording) {
      setIndicatorVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setIndicatorVisible(false), VOICE_SAMPLE_INDICATOR_LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [capturing, recording]);

  const decide = useCallback(async (accepted: boolean) => {
    const response = await fetch("/api/voice-sample/consent", {
      method: "POST",
      body: JSON.stringify({ accepted }),
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
    });
    if (!response.ok) throw new Error("Não foi possível salvar sua resposta.");
    setStatus(await response.json() as VoiceSampleStatus);
    if (!accepted) resetCollection();
  }, [resetCollection]);

  /** Withdraws consent: deletes the saved sample and anything collected so far. */
  const withdraw = useCallback(async () => {
    const response = await fetch("/api/voice-sample", { method: "DELETE", credentials: "same-origin" });
    if (!response.ok) throw new Error("Não foi possível apagar sua amostra de voz.");
    setStatus(await response.json() as VoiceSampleStatus);
    resetCollection();
    setPhase("idle");
    setError(null);
  }, [resetCollection]);

  return {
    status,
    /** Ask for consent once, the first time the member joins a voice room. */
    needsConsent: Boolean(authenticated && status && status.consent === null && voiceChannel && !inAfkChannel),
    recording,
    /** Show the recording indicator: while capturing, and briefly after. */
    indicatorVisible,
    collectedSeconds,
    phase,
    error,
    decide,
    withdraw,
  };
}
