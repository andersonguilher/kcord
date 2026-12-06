import type { Server } from "node:http";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { SERVICE_DISCONTINUED, isServiceShutdown, refuseWhenShutdown } from "../server/shutdown.ts";

let server: Server | undefined;

async function listen(enabled: boolean) {
  const app = express();
  app.use(refuseWhenShutdown(enabled));
  app.get("/api/health", (_request, response) => response.json({ ok: true, discontinued: enabled }));
  app.get("/api/auth/me", (_request, response) => response.json({ signedIn: true }));
  app.get("/files/:name", (_request, response) => response.send("file"));
  app.get("/avatars/:name", (_request, response) => response.send("avatar"));
  app.get("/downloads/:name", (_request, response) => response.send("installer"));
  app.get("/download", (_request, response) => response.send("installer"));
  app.get("/auth/discord/login", (_request, response) => response.send("login"));
  app.get("/", (_request, response) => response.send("client"));
  app.get("/assets/app.js", (_request, response) => response.send("script"));
  app.get("/apiary", (_request, response) => response.send("not the api"));
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  const address = server?.address();
  if (!address || typeof address === "string") throw new Error("server did not start");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

describe("service shutdown flag", () => {
  it("is off unless KAFCORD_SHUTDOWN is explicitly on", () => {
    expect(isServiceShutdown({})).toBe(false);
    expect(isServiceShutdown({ KAFCORD_SHUTDOWN: "" })).toBe(false);
    expect(isServiceShutdown({ KAFCORD_SHUTDOWN: "0" })).toBe(false);
    expect(isServiceShutdown({ KAFCORD_SHUTDOWN: "false" })).toBe(false);
    expect(isServiceShutdown({ KAFCORD_SHUTDOWN: "1" })).toBe(true);
    expect(isServiceShutdown({ KAFCORD_SHUTDOWN: " TRUE " })).toBe(true);
    expect(isServiceShutdown({ KAFCORD_SHUTDOWN: "yes" })).toBe(true);
  });
});

describe("refuseWhenShutdown", () => {
  it("lets everything through while the service is running", async () => {
    const base = await listen(false);
    for (const path of ["/api/auth/me", "/files/a.png", "/avatars/a.png", "/downloads/x.exe", "/download", "/auth/discord/login"]) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(200);
    }
  });

  it("answers 410 with the discontinued code on accounts, API, files and downloads", async () => {
    const base = await listen(true);
    for (const path of ["/api/auth/me", "/files/a.png", "/avatars/a.png", "/downloads/x.exe", "/download", "/auth/discord/login"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status, path).toBe(410);
      expect(await response.json(), path).toMatchObject({ error: SERVICE_DISCONTINUED });
    }
  });

  it("refuses write requests too", async () => {
    const base = await listen(true);
    const response = await fetch(`${base}/api/anything`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(410);
  });

  it("keeps the health check and the client reachable so the farewell screen can load", async () => {
    const base = await listen(true);
    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ discontinued: true });
    expect(await (await fetch(`${base}/`)).text()).toBe("client");
    expect(await (await fetch(`${base}/assets/app.js`)).text()).toBe("script");
  });

  it("matches whole path segments, not prefixes of other names", async () => {
    const base = await listen(true);
    expect((await fetch(`${base}/apiary`)).status).toBe(200);
  });
});
