import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppStateStore } from "../server/app-state.ts";
import { createSoundboardRouter, createSoundboardStore, parseDiscordSounds, registerSoundboardHandlers, sniffSoundFormat } from "../server/soundboard.ts";
import type { Member } from "../server/types.ts";

const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]);
const ogg = new Uint8Array([...Buffer.from("OggS"), 0, 0, 0, 0]);
const discordList = {
  items: [
    { sound_id: "900000000000000001", name: "Buzina", volume: 0.5, emoji_id: null, emoji_name: "📣" },
    { sound_id: "900000000000000002", name: "Aplauso", volume: 1, emoji_id: "800000000000000001", emoji_name: "palmas" },
  ],
};
const files: Record<string, Uint8Array> = { "900000000000000001": mp3, "900000000000000002": ogg };
const download = async (id: string) => files[id] ?? new Uint8Array();

let directory: string;
let state: AppStateStore;
let server: HttpServer | undefined;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "kcord-soundboard-"));
  state = new AppStateStore(join(directory, "state.sqlite"));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  state.close();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

const portOf = (listening: HttpServer | undefined) => (listening?.address() as AddressInfo | undefined)?.port;
const store = () => createSoundboardStore(state, join(directory, "soundboard"));
const storedFiles = () => readdirSync(join(directory, "soundboard")).sort();

describe("soundboard files", () => {
  it("accepts only MP3 and Ogg content", () => {
    expect(sniffSoundFormat(mp3)).toBe("mp3");
    expect(sniffSoundFormat(new Uint8Array(Buffer.from("ID3\u0004rest")))).toBe("mp3");
    expect(sniffSoundFormat(ogg)).toBe("ogg");
    expect(sniffSoundFormat(new Uint8Array(Buffer.from("<html>")))).toBeNull();
    expect(sniffSoundFormat(new Uint8Array())).toBeNull();
  });

  it("validates what Discord lists", () => {
    const sounds = parseDiscordSounds({
      items: [
        ...discordList.items,
        { sound_id: "../../etc/passwd", name: "x" },
        { sound_id: "900000000000000003", name: "  ", volume: 9, emoji_id: "a/b", emoji_name: null },
      ],
    });
    expect(sounds).toEqual([
      { id: "900000000000000001", name: "Buzina", volume: 0.5, emoji: "📣", emojiUrl: null },
      { id: "900000000000000002", name: "Aplauso", volume: 1, emoji: null, emojiUrl: "https://cdn.discordapp.com/emojis/800000000000000001.webp?size=48" },
      { id: "900000000000000003", name: "Efeito", volume: 1, emoji: null, emojiUrl: null },
    ]);
    expect(() => parseDiscordSounds({ message: "erro" })).toThrow();
  });

  it("stores the sounds sorted by name and keeps them across restarts", async () => {
    const result = await store().replace(parseDiscordSounds(discordList), download);
    expect(result).toEqual({ imported: 2, total: 2, failed: [] });
    expect(storedFiles()).toEqual(["900000000000000001.mp3", "900000000000000002.ogg"]);
    expect(store().list().map((sound) => sound.name)).toEqual(["Aplauso", "Buzina"]);
    expect(store().list()[0]).not.toHaveProperty("format");
  });

  it("removes sounds that left Discord and keeps the old copy of one that fails", async () => {
    const soundboard = store();
    const source = parseDiscordSounds(discordList);
    await soundboard.replace(source, download);

    const kept = await soundboard.replace(source, async (id) => {
      if (id === "900000000000000002") throw new Error("offline");
      return download(id);
    });
    expect(kept).toEqual({ imported: 1, total: 2, failed: ["Aplauso"] });
    expect(soundboard.has("900000000000000002")).toBe(true);

    await soundboard.replace(source.slice(0, 1), download);
    expect(storedFiles()).toEqual(["900000000000000001.mp3"]);
    expect(soundboard.has("900000000000000002")).toBe(false);
  });

  it("changes nothing when no sound can be downloaded", async () => {
    const soundboard = store();
    await soundboard.replace(parseDiscordSounds(discordList), download);
    await expect(soundboard.replace(parseDiscordSounds(discordList), async () => new Uint8Array(Buffer.from("<html>")))).rejects.toThrow("Nada foi alterado");
    expect(soundboard.list()).toHaveLength(2);
    expect(storedFiles()).toHaveLength(2);
  });
});

describe("soundboard routes", () => {
  async function listen(options: { signedIn?: boolean; allowed?: boolean; guildSounds?: unknown } = {}) {
    const soundboard = store();
    const onUpdate = vi.fn();
    const app = express();
    app.use(express.json());
    app.use(createSoundboardRouter({
      store: soundboard,
      isSignedIn: () => options.signedIn ?? true,
      authorizeImport: (_request, response) => {
        if (options.allowed ?? true) return true;
        response.status(403).json({ error: "não" });
        return false;
      },
      fetchGuildSounds: async () => options.guildSounds ?? discordList,
      download,
      onUpdate,
    }));
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    const base = `http://127.0.0.1:${portOf(server)}`;
    const post = (action: string, body: unknown) => fetch(`${base}/api/discord/soundboard/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { base, post, soundboard, onUpdate };
  }

  it("previews without changing anything, then imports after confirmation", async () => {
    const { base, post, soundboard, onUpdate } = await listen();
    const preview = await post("preview", { guildId: "1" });
    expect((await preview.json() as { sounds: unknown[] }).sounds).toHaveLength(2);
    expect(soundboard.list()).toHaveLength(0);

    expect((await post("apply", { guildId: "1" })).status).toBe(400);
    const applied = await post("apply", { guildId: "1", confirmation: "IMPORTAR EFEITOS" });
    expect(await applied.json()).toEqual({ imported: 2, total: 2, failed: [] });
    expect(onUpdate).toHaveBeenCalledWith(soundboard.list());

    const audio = await fetch(`${base}/api/soundboard/sounds/900000000000000002/audio`);
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-type")).toBe("audio/ogg");
    expect(audio.headers.get("x-content-type-options")).toBe("nosniff");
    expect(audio.headers.get("content-disposition")).toContain("attachment");
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(ogg);
    expect((await fetch(`${base}/api/soundboard/sounds/123/audio`)).status).toBe(404);
  });

  it("refuses visitors and people who may not import", async () => {
    const { base, post, soundboard } = await listen({ signedIn: false, allowed: false });
    expect((await fetch(`${base}/api/soundboard/sounds/900000000000000001/audio`)).status).toBe(401);
    expect((await post("preview", { guildId: "1" })).status).toBe(403);
    expect((await post("apply", { guildId: "1", confirmation: "IMPORTAR EFEITOS" })).status).toBe(403);
    expect(soundboard.list()).toHaveLength(0);
  });

  it("never replaces the soundboard with an empty list", async () => {
    const { post, onUpdate } = await listen({ guildSounds: { items: [] } });
    expect((await post("apply", { guildId: "1", confirmation: "IMPORTAR EFEITOS" })).status).toBe(404);
    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe("soundboard:play", () => {
  let io: Server;
  let members: Map<string, Member>;
  let clients: ClientSocket[];

  beforeEach(async () => {
    const soundboard = store();
    await soundboard.replace(parseDiscordSounds(discordList), download);
    server = createServer();
    io = new Server(server);
    members = new Map();
    clients = [];
    io.on("connection", (socket) => {
      const room = String(socket.handshake.auth.room);
      members.set(socket.id, {
        socketId: socket.id, name: "x", voiceChannelId: room || null, roleIds: [], micEnabled: true, deafened: false,
        serverMuted: false, serverDeafened: false, cameraEnabled: false, screenSharing: false, voiceDetected: false, lastActiveAt: 0,
      });
      if (room) socket.join(`voice:${room}`);
      registerSoundboardHandlers(socket, { io, members, store: soundboard, isAfkChannel: (id) => id === "afk" });
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    await io.close();
    server = undefined;
  });

  async function join(room: string) {
    const client = connect(`http://127.0.0.1:${portOf(server)}`, { transports: ["websocket"], auth: { room }, forceNew: true });
    clients.push(client);
    await new Promise<void>((resolve) => client.once("connect", () => resolve()));
    const played: unknown[] = [];
    client.on("soundboard:played", (event) => played.push(event));
    const member = () => members.get(client.id ?? "") as Member;
    const play = (soundId = "900000000000000001") => new Promise<{ ok: boolean }>((resolve) => client.emit("soundboard:play", { soundId }, resolve));
    return { client, played, member, play };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  it("reaches everyone in the sender's room and nobody else", async () => {
    const sender = await join("cafe");
    const listener = await join("cafe");
    const outsider = await join("estudio");
    expect(await sender.play()).toEqual({ ok: true });
    await settle();
    const event = { soundId: "900000000000000001", peerId: sender.client.id };
    expect(sender.played).toEqual([event]);
    expect(listener.played).toEqual([event]);
    expect(outsider.played).toEqual([]);
    expect(sender.member().lastActiveAt).toBeGreaterThan(0);
  });

  it("limits how often one member can play", async () => {
    const sender = await join("cafe");
    expect((await sender.play()).ok).toBe(true);
    expect((await sender.play()).ok).toBe(false);
  });

  it.each([
    ["muted", { micEnabled: false }],
    ["deafened", { deafened: true }],
    ["server muted", { serverMuted: true }],
    ["server deafened", { serverDeafened: true }],
  ])("refuses a %s member", async (_label, changes) => {
    const sender = await join("cafe");
    const listener = await join("cafe");
    Object.assign(sender.member(), changes);
    expect((await sender.play()).ok).toBe(false);
    await settle();
    expect(listener.played).toEqual([]);
  });

  it("refuses the AFK channel, members out of voice and unknown sounds", async () => {
    expect((await (await join("afk")).play()).ok).toBe(false);
    expect((await (await join("")).play()).ok).toBe(false);
    expect((await (await join("cafe")).play("123")).ok).toBe(false);
  });

  it("survives a payload without an acknowledgement", async () => {
    const sender = await join("cafe");
    sender.client.emit("soundboard:play", null);
    expect((await sender.play()).ok).toBe(true);
  });
});
