import { useCallback, useEffect, useState } from "react";

export const SOUND_FAVORITES_KEY = "kafcord:soundboard-favorites";

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(SOUND_FAVORITES_KEY) ?? "[]") as unknown;
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The sound effects this person starred, saved on this device. */
export function useSoundFavorites() {
  const [favorites, setFavorites] = useState(restore);

  useEffect(() => { localStorage.setItem(SOUND_FAVORITES_KEY, JSON.stringify(favorites)); }, [favorites]);

  const toggleFavorite = useCallback((soundId: string) => {
    setFavorites((current) => current.includes(soundId) ? current.filter((id) => id !== soundId) : [...current, soundId]);
  }, []);

  return { favorites, toggleFavorite };
}
