import { useCallback, useEffect, useRef, useState } from "react";
import type { SoundboardPlayed, SoundboardSound } from "../../shared/protocol";
import type { SinkAudioElement } from "../types";

export const SOUNDBOARD_VOLUME_KEY = "kafcord:soundboard-volume";
const MAX_SIMULTANEOUS = 6;
/** Longer than any Discord effect (5.2 s), in case the player never reports the end. */
const BADGE_TIMEOUT_MS = 6000;

type SoundboardOptions = {
  outputDeviceId: string;
  outputVolume: number;
  deafened: boolean;
  voiceChannel: string | null;
  /** The volume this listener chose for the sender, from 0 to 100. */
  volumeForPeer: (peerId: string) => number;
};

/** The community soundboard: the list, the listener's effect volume and playback of what the room sends. */
export function useSoundboard(options: SoundboardOptions) {
  const [sounds, setSounds] = useState<SoundboardSound[]>([]);
  const [effectsVolume, setEffectsVolume] = useState(() => Number(localStorage.getItem(SOUNDBOARD_VOLUME_KEY) ?? 100));
  /** The effect each connection is playing right now, shown next to their name. */
  const [playingByPeer, setPlayingByPeer] = useState<Record<string, SoundboardSound>>({});
  // The socket handler is registered once, so it reads the latest values from here.
  const latestRef = useRef({ ...options, sounds, effectsVolume });
  latestRef.current = { ...options, sounds, effectsVolume };
  const playingRef = useRef(new Set<HTMLAudioElement>());
  const badgeTimersRef = useRef(new Map<string, number>());

  useEffect(() => { localStorage.setItem(SOUNDBOARD_VOLUME_KEY, String(effectsVolume)); }, [effectsVolume]);

  const stopSounds = useCallback(() => {
    for (const audio of playingRef.current) audio.pause();
    playingRef.current.clear();
  }, []);

  const clearBadge = useCallback((peerId: string) => {
    window.clearTimeout(badgeTimersRef.current.get(peerId));
    badgeTimersRef.current.delete(peerId);
    setPlayingByPeer((current) => {
      if (!(peerId in current)) return current;
      const { [peerId]: _finished, ...rest } = current;
      return rest;
    });
  }, []);

  const onSoundPlayed = useCallback(({ soundId, peerId }: SoundboardPlayed) => {
    const latest = latestRef.current;
    const sound = latest.sounds.find((candidate) => candidate.id === soundId);
    if (!sound || !latest.voiceChannel) return;
    window.clearTimeout(badgeTimersRef.current.get(peerId));
    badgeTimersRef.current.set(peerId, window.setTimeout(() => clearBadge(peerId), BADGE_TIMEOUT_MS));
    setPlayingByPeer((current) => ({ ...current, [peerId]: sound }));

    const volume = (latest.outputVolume / 100) * (latest.effectsVolume / 100) * (latest.volumeForPeer(peerId) / 100) * sound.volume;
    if (latest.deafened || volume <= 0) return;
    const audio = new Audio(`/api/soundboard/sounds/${encodeURIComponent(sound.id)}/audio`) as SinkAudioElement;
    audio.volume = Math.min(1, volume);
    const oldest = playingRef.current.size >= MAX_SIMULTANEOUS ? playingRef.current.values().next().value : undefined;
    if (oldest) {
      oldest.pause();
      playingRef.current.delete(oldest);
    }
    playingRef.current.add(audio);
    audio.addEventListener("ended", () => {
      playingRef.current.delete(audio);
      clearBadge(peerId);
    }, { once: true });
    void (async () => {
      if (latest.outputDeviceId && audio.setSinkId) await audio.setSinkId(latest.outputDeviceId).catch(() => undefined);
      // Stopped (left the room or deafened) while the output device was being selected.
      if (!playingRef.current.has(audio)) return;
      await audio.play().catch(() => playingRef.current.delete(audio));
    })();
  }, [clearBadge]);

  // Nothing keeps playing after leaving or switching rooms, or after deafening.
  useEffect(() => {
    if (!options.voiceChannel) return undefined;
    return () => {
      stopSounds();
      for (const timer of badgeTimersRef.current.values()) window.clearTimeout(timer);
      badgeTimersRef.current.clear();
      setPlayingByPeer({});
    };
  }, [options.voiceChannel, stopSounds]);
  useEffect(() => { if (options.deafened) stopSounds(); }, [options.deafened, stopSounds]);

  return { sounds, setSounds, effectsVolume, setEffectsVolume, playingByPeer, onSoundPlayed };
}
