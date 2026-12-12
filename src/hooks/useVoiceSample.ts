import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import { VOICE_SAMPLE_PROGRESS_STEP_SECONDS, VOICE_SAMPLE_SECONDS, type VoiceSampleStatus } from "../../shared/voice-sample";
import { createVoiceSampleRecorder, encodeVoiceSampleWav, type VoiceSampleRecorder } from "../lib/voiceSample";
import { clearVoicePhrases, loadVoicePhrases, saveVoicePhrase } from "../lib/voiceSampleStorage";

type VoiceSampleOptions = {
  /** Only members signed in with Discord can donate a sample. */
  authenticated: boolean;
  /** The signed-in account; what it has collected is kept on the device under this ID. */
  owner: string | null;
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

/**
 * The most the WAV holds, pauses included: well under the server's limit, so a
 * long phrase or a failed upload can never make the file grow without end.
 */
export const VOICE_SAMPLE_UPLOAD_MAX_SECONDS = 90;
/** After a failed upload, the next try waits at least this long. */
export const VOICE_SAMPLE_RETRY_MS = 60_000;
/** Pause the WAV encoder puts between phrases (see `encodeVoiceSampleWav`). */
const PHRASE_GAP_SECONDS = 0.25;

export type VoiceSamplePhase = "idle" | "recording" | "uploading" | "saved" | "error";

/**
 * The voice sample donated to the SkyHub project: asks once for consent, then
 * collects only the moments the member speaks in calls until they add up to a
 * minute, and sends them joined as one WAV. Phrases are also kept on the device
 * until then, so they add up across calls, reloads and restarts.
 */
export function useVoiceSample({ authenticated, owner, voiceChannel, inAfkChannel, localAudioRef, microphoneVersion, speaking }: VoiceSampleOptions) {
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
  const failedAtRef = useRef(0);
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
      failedAtRef.current = 0;
      setPhase("saved");
    } catch (uploadError) {
      failedAtRef.current = Date.now();
      // The phrases stay in memory; a phrase spoken a minute later retries the upload.
      setError(uploadError instanceof Error ? uploadError.message : "Não foi possível enviar a amostra de voz.");
      setPhase("error");
    } finally {
      uploadingRef.current = false;
    }
  }, [resetCollection]);

  const pending = status?.consent === "accepted" && status.seconds === null;
  /** The account whose stored phrases are back in memory. */
  const [restoredOwner, setRestoredOwner] = useState<string | null>(null);
  const restored = pending && restoredOwner === (owner ?? "");

  // Brings back what earlier runs collected before recording anything new.
  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    void (owner ? loadVoicePhrases(owner) : Promise.resolve(null)).then((stored) => {
      if (cancelled) return;
      if (stored) {
        phrasesRef.current = stored.phrases;
        sampleRateRef.current = stored.sampleRate;
        setCollectedSeconds(stored.phrases.reduce((total, part) => total + part.length, 0) / stored.sampleRate);
      }
      setRestoredOwner(owner ?? "");
    });
    return () => {
      cancelled = true;
      setRestoredOwner(null);
      resetCollection();
    };
  }, [owner, pending, resetCollection]);

  // Once nothing is pending (sample sent or consent withdrawn), nothing stays on the device.
  const settled = status !== null && !pending;
  useEffect(() => {
    if (settled && owner) void clearVoicePhrases(owner);
  }, [owner, settled]);

  const recording = Boolean(restored && voiceChannel && !inAfkChannel);

  // One recorder per microphone capture while the member is in a call and still owes a sample.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new capture (`microphoneVersion`) replaces the stream in `localAudioRef`.
  useEffect(() => {
    const stream = localAudioRef.current;
    if (!recording || !stream) return;
    let cancelled = false;
    void createVoiceSampleRecorder(stream, (phrase) => {
      const rate = sampleRateRef.current;
      // The end of a phrase may arrive after the sample was sent or the consent withdrawn.
      if (!rate) return;
      const speech = () => phrasesRef.current.reduce((total, part) => total + part.length, 0) / rate;
      // Room left in the file once this phrase's pause is counted; anything past it is dropped.
      const room = Math.floor((VOICE_SAMPLE_UPLOAD_MAX_SECONDS - speech() - phrasesRef.current.length * PHRASE_GAP_SECONDS) * rate);
      if (room > 0) {
        const kept = phrase.length > room ? phrase.slice(0, room) : phrase;
        phrasesRef.current.push(kept);
        if (owner) void saveVoicePhrase(owner, rate, kept);
      }
      const seconds = speech();
      setCollectedSeconds(seconds);
      if (seconds >= VOICE_SAMPLE_SECONDS && Date.now() - failedAtRef.current >= VOICE_SAMPLE_RETRY_MS) void upload();
    }).then((recorder) => {
      if (!recorder) return;
      if (cancelled) {
        recorder.stop();
        return;
      }
      // Phrases at another rate cannot share one file; start over at the new rate.
      if (sampleRateRef.current && sampleRateRef.current !== recorder.sampleRate) {
        resetCollection();
        if (owner) void clearVoicePhrases(owner);
      }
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
  }, [localAudioRef, microphoneVersion, owner, recording, resetCollection, upload]);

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

  // The owner's panel follows the count while the sample is pending. The first
  // report is what this device already holds.
  const reportedRef = useRef<number | null>(null);
  useEffect(() => {
    if (!restored) {
      reportedRef.current = null;
      return;
    }
    const seconds = Math.min(VOICE_SAMPLE_SECONDS, Math.floor(collectedSeconds));
    const reported = reportedRef.current;
    const grew = reported === null || seconds - reported >= VOICE_SAMPLE_PROGRESS_STEP_SECONDS;
    const completed = seconds === VOICE_SAMPLE_SECONDS && reported !== seconds;
    if (!grew && !completed && !(reported !== null && seconds < reported)) return;
    reportedRef.current = seconds;
    void fetch("/api/voice-sample/progress", {
      method: "POST",
      body: JSON.stringify({ seconds }),
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
    }).catch(() => undefined);
  }, [collectedSeconds, restored]);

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
    needsConsent: Boolean(authenticated && status && (status.consent === null || status.askAgain) && voiceChannel && !inAfkChannel),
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
