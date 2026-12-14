import { useCallback, useEffect, useMemo, useState } from "react";
import { type AnnouncementStatus, currentAnnouncements } from "../../shared/announcements";

/**
 * New features the member has not closed yet, oldest first. `enabled` waits until
 * nothing more important is on screen (terms, voice consent). Closing one hides it
 * at once and records it on the server, so it does not come back on any device.
 */
export function useAnnouncements(enabled: boolean) {
  const [seen, setSeen] = useState<Set<string> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void fetch("/api/announcements", { cache: "no-store", credentials: "same-origin" })
      .then((response) => response.ok ? response.json() as Promise<AnnouncementStatus> : null)
      .then((result) => { if (active && result) setSeen((current) => new Set([...(current ?? []), ...result.seen])); })
      // Without an answer nothing is shown: better to miss a popup than to repeat one.
      .catch(() => undefined);
    return () => { active = false; };
  }, [enabled]);

  const pending = useMemo(
    () => (seen ? currentAnnouncements().filter((entry) => !seen.has(entry.id)) : []),
    [seen],
  );

  const dismiss = useCallback((id: string) => {
    setSeen((current) => new Set([...(current ?? []), id]));
    void fetch(`/api/announcements/${encodeURIComponent(id)}/seen`, { method: "POST", credentials: "same-origin" })
      // If it is not saved, it shows again on the next visit; nothing else depends on it.
      .catch(() => undefined);
  }, []);

  return { current: enabled ? pending[0] ?? null : null, remaining: pending.length, dismiss };
}
