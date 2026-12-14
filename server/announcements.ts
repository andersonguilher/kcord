import express from "express";
import { ANNOUNCEMENT_ID_PATTERN, ANNOUNCEMENTS, type AnnouncementStatus } from "../shared/announcements.ts";
import type { AppStateStore } from "./app-state.ts";

const STATE_KEY = "announcements-seen";
const discordIdPattern = /^\d{1,20}$/;
const knownIds = new Set(ANNOUNCEMENTS.map((entry) => entry.id));

/** Which feature announcements each member closed, keyed by the immutable Discord user ID. */
export function createAnnouncementStore(state: AppStateStore) {
  const records = (): Record<string, Record<string, string>> => {
    const stored = state.get<Record<string, Record<string, string>>>(STATE_KEY);
    return stored && typeof stored === "object" ? stored : {};
  };

  return {
    status(discordUserId: string): AnnouncementStatus {
      const seen = records()[discordUserId];
      return { seen: seen && typeof seen === "object" ? Object.keys(seen).filter((id) => knownIds.has(id)) : [] };
    },
    markSeen(discordUserId: string, id: string): AnnouncementStatus {
      const all = records();
      const mine = all[discordUserId] && typeof all[discordUserId] === "object" ? all[discordUserId] : {};
      if (!mine[id]) {
        mine[id] = new Date().toISOString();
        all[discordUserId] = mine;
        state.set(STATE_KEY, all);
      }
      return this.status(discordUserId);
    },
  };
}

export type AnnouncementStore = ReturnType<typeof createAnnouncementStore>;

export function createAnnouncementsRouter({ store, identify }: {
  store: AnnouncementStore;
  identify: (request: express.Request) => { discordUserId: string } | null;
}) {
  const router = express.Router();

  const member = (request: express.Request, response: express.Response) => {
    const identity = identify(request);
    if (!identity || !discordIdPattern.test(identity.discordUserId)) {
      response.status(401).json({ error: "Entre com o Discord para continuar." });
      return null;
    }
    return identity;
  };

  router.get("/api/announcements", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    response.setHeader("Cache-Control", "no-store");
    response.json(store.status(identity.discordUserId));
  });

  router.post("/api/announcements/:id/seen", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    const id = String(request.params.id);
    // Only ids the app ships: a member cannot fill the store with made-up keys.
    if (!ANNOUNCEMENT_ID_PATTERN.test(id) || !knownIds.has(id)) {
      response.status(404).json({ error: "Novidade desconhecida." });
      return;
    }
    response.json(store.markSeen(identity.discordUserId, id));
  });

  return router;
}
