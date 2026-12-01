import { useCallback, useEffect, useState } from "react";

export const STREAM_VOLUMES_KEY = "kafcord:stream-volumes";

export type StreamVolume = { volume: number; muted: boolean };

export const FULL_STREAM_VOLUME: StreamVolume = { volume: 100, muted: false };

function restore(): Record<string, StreamVolume> {
  try {
    const saved = JSON.parse(localStorage.getItem(STREAM_VOLUMES_KEY) ?? "{}") as Record<string, Partial<StreamVolume> | null>;
    return Object.fromEntries(Object.entries(saved).flatMap(([key, entry]) => {
      const volume = Number(entry?.volume);
      // An audio element refuses a volume outside its range.
      return Number.isFinite(volume) ? [[key, { volume: Math.min(100, Math.max(0, volume)), muted: entry?.muted === true }]] : [];
    }));
  } catch {
    return {};
  }
}

/**
 * How loud each member's shared screen plays, kept apart from how loud their
 * voice plays and saved per member in localStorage.
 */
export function useStreamVolumes() {
  const [volumes, setVolumes] = useState(restore);

  useEffect(() => { localStorage.setItem(STREAM_VOLUMES_KEY, JSON.stringify(volumes)); }, [volumes]);

  const streamVolume = (key: string) => volumes[key] ?? FULL_STREAM_VOLUME;

  /** Choosing a volume also unmutes. */
  const setStreamVolume = useCallback((key: string, volume: number) => {
    setVolumes((current) => ({ ...current, [key]: { volume, muted: false } }));
  }, []);

  /** Unmuting brings the chosen volume back; from zero it goes to full volume. */
  const toggleStreamMute = useCallback((key: string) => {
    setVolumes((current) => {
      const { volume, muted } = current[key] ?? FULL_STREAM_VOLUME;
      const silent = muted || volume === 0;
      return { ...current, [key]: silent ? { volume: volume || 100, muted: false } : { volume, muted: true } };
    });
  }, []);

  return { streamVolume, setStreamVolume, toggleStreamMute };
}
