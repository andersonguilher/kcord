import { existsSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAnnouncementStore, createAnnouncementsRouter } from "../server/announcements.ts";
import { ANNOUNCEMENT_DAYS, ANNOUNCEMENT_ID_PATTERN, ANNOUNCEMENTS, currentAnnouncements } from "../shared/announcements.ts";

function memoryState() {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string) => structuredClone(values.get(key)) as T | undefined,
    set: (key: string, value: unknown) => { values.set(key, structuredClone(value)); },
  };
}

describe("the announcement list", () => {
  it("has permanent, unique ids, a real picture and a release day", () => {
    const ids = ANNOUNCEMENTS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of ANNOUNCEMENTS) {
      expect(entry.id).toMatch(ANNOUNCEMENT_ID_PATTERN);
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.image.alt.length).toBeGreaterThan(10);
      expect(existsSync(join("public", entry.image.src))).toBe(true);
    }
  });

  it("announces a feature from its release day until it is old", () => {
    const metar = ANNOUNCEMENTS.find((entry) => entry.id === "metar-command");
    if (!metar) throw new Error("the /metar announcement is missing");
    const released = Date.parse(`${metar.date}T00:00:00Z`);
    expect(currentAnnouncements(released - 1)).not.toContain(metar);
    expect(currentAnnouncements(released + 1)).toContain(metar);
    expect(currentAnnouncements(released + ANNOUNCEMENT_DAYS * 86_400_000)).not.toContain(metar);
  });
});

describe("announcements route", () => {
  let server: Server;
  let base: string;
  let user: string | null;
  let state: ReturnType<typeof memoryState>;

  beforeEach(async () => {
    user = "111111111111111111";
    state = memoryState();
    const app = express();
    app.use(createAnnouncementsRouter({ store: createAnnouncementStore(state as never), identify: () => (user ? { discordUserId: user } : null) }));
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not start");
    base = `http://127.0.0.1:${address.port}/api/announcements`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("remembers what each member closed, apart from the others", async () => {
    expect(await (await fetch(base)).json()).toEqual({ seen: [] });
    const closed = await fetch(`${base}/metar-command/seen`, { method: "POST" });
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({ seen: ["metar-command"] });
    // Closing twice keeps one record and its first date.
    const first = state.get<Record<string, Record<string, string>>>("announcements-seen");
    await fetch(`${base}/metar-command/seen`, { method: "POST" });
    expect(state.get("announcements-seen")).toEqual(first);
    expect(await (await fetch(base)).json()).toEqual({ seen: ["metar-command"] });
    user = "222222222222222222";
    expect(await (await fetch(base)).json()).toEqual({ seen: [] });
  });

  it("refuses visitors and ids the app does not ship", async () => {
    expect((await fetch(`${base}/inventada/seen`, { method: "POST" })).status).toBe(404);
    expect((await fetch(`${base}/..%2Fx/seen`, { method: "POST" })).status).toBe(404);
    expect(state.get("announcements-seen")).toBeUndefined();
    user = null;
    expect((await fetch(base)).status).toBe(401);
    expect((await fetch(`${base}/metar-command/seen`, { method: "POST" })).status).toBe(401);
  });

  it("ignores stored ids that are no longer announced", async () => {
    state.set("announcements-seen", { "111111111111111111": { "removida": "2026-01-01T00:00:00Z", "metar-command": "2026-12-14T00:00:00Z" } });
    expect(await (await fetch(base)).json()).toEqual({ seen: ["metar-command"] });
  });
});
