import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import multer from "multer";
import type { Server, Socket } from "socket.io";
import { parsePayload, soundboardImportSchema, soundboardPlaySchema, soundboardUploadSchema, type ChatAck, type SoundboardSound } from "../shared/protocol.ts";
import { MAX_SOUND_BYTES } from "../shared/soundboard-limits.ts";
import type { AppStateStore } from "./app-state.ts";
import type { Member } from "./types.ts";

const MAX_SOUNDS = 250;
const PLAY_COOLDOWN_MS = 1000;
const PARALLEL_DOWNLOADS = 4;
const STATE_KEY = "soundboard";
const soundIdPattern = /^\d{1,20}$/;

type SoundFormat = "mp3" | "ogg" | "wav";
type StoredSound = SoundboardSound & { format: SoundFormat };
/** A sound as listed by Discord, already validated. */
type SourceSound = SoundboardSound;

const contentTypes: Record<SoundFormat, string> = { mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav" };

/** The audio format named by the file's first bytes; anything else is refused. */
export function sniffSoundFormat(bytes: Uint8Array): SoundFormat | null {
  const startsWith = (signature: string, offset = 0) => [...signature].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  if (startsWith("OggS")) return "ogg";
  if (startsWith("RIFF") && startsWith("WAVE", 8)) return "wav";
  // MP3: an ID3 tag, or straight into an MPEG audio frame.
  if (startsWith("ID3") || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return "mp3";
  return null;
}

/** Turns Discord's `{ items: [...] }` answer into the sounds KCord can keep. */
export function parseDiscordSounds(payload: unknown): SourceSound[] {
  const items = (payload as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) throw new Error("O Discord retornou uma lista de efeitos em formato inesperado.");
  return items.slice(0, MAX_SOUNDS).flatMap((item): SourceSound[] => {
    const sound = item as { sound_id?: unknown; name?: unknown; volume?: unknown; emoji_id?: unknown; emoji_name?: unknown } | null;
    const id = typeof sound?.sound_id === "string" ? sound.sound_id : "";
    if (!soundIdPattern.test(id)) return [];
    const name = String(sound?.name ?? "").trim().slice(0, 32) || "Efeito";
    const volume = typeof sound?.volume === "number" && Number.isFinite(sound.volume) ? Math.max(0, Math.min(1, sound.volume)) : 1;
    const emojiId = typeof sound?.emoji_id === "string" && soundIdPattern.test(sound.emoji_id) ? sound.emoji_id : null;
    return [{
      id,
      name,
      volume,
      // A custom emoji comes as an image; a standard one as the character itself.
      emoji: !emojiId && typeof sound?.emoji_name === "string" ? sound.emoji_name.slice(0, 16) || null : null,
      emojiUrl: emojiId ? `https://cdn.discordapp.com/emojis/${emojiId}.webp?size=48` : null,
    }];
  });
}

/** Downloads one sound from Discord's CDN, refusing oversized files. */
export async function downloadDiscordSound(soundId: string): Promise<Uint8Array> {
  const response = await fetch(`https://cdn.discordapp.com/soundboard-sounds/${encodeURIComponent(soundId)}`, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok || !response.body) throw new Error(`O Discord retornou HTTP ${response.status}.`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_SOUND_BYTES) throw new Error("O arquivo do efeito é grande demais.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The community soundboard: the list lives in the database and each file in
 * `directory`, named only by the sound's numeric ID and sniffed format.
 */
export function createSoundboardStore(state: AppStateStore, directory: string) {
  const fileName = (sound: StoredSound) => `${sound.id}.${sound.format}`;

  function load(): StoredSound[] {
    const stored = state.get<StoredSound[]>(STATE_KEY);
    if (!Array.isArray(stored)) return [];
    return stored.filter((sound) => soundIdPattern.test(String(sound?.id)) && Object.hasOwn(contentTypes, sound.format));
  }

  let sounds = load();

  const byName = (left: StoredSound, right: StoredSound) => left.name.localeCompare(right.name, "pt-BR") || left.id.localeCompare(right.id);

  function writeSound(sound: StoredSound, bytes: Uint8Array) {
    mkdirSync(directory, { recursive: true });
    const target = join(directory, fileName(sound));
    writeFileSync(`${target}.tmp`, bytes);
    renameSync(`${target}.tmp`, target);
  }

  function save(next: StoredSound[]) {
    state.set(STATE_KEY, next);
    sounds = next;
  }

  function deleteFile(entry: string) {
    try {
      unlinkSync(join(directory, entry));
    } catch (error) {
      console.warn(`Não foi possível remover o efeito sonoro antigo ${entry}.`, error);
    }
  }

  return {
    directory,
    list: (): SoundboardSound[] => sounds.map(({ format: _format, ...sound }) => sound),
    has: (id: string) => sounds.some((sound) => sound.id === id),
    file(id: string) {
      const sound = sounds.find((candidate) => candidate.id === id);
      return sound ? { name: fileName(sound), contentType: contentTypes[sound.format] } : undefined;
    },
    isFull: () => sounds.length >= MAX_SOUNDS,
    /** Keeps an uploaded effect. Null when the content is not a supported audio file. */
    add({ name, emoji, bytes }: { name: string; emoji: string | null; bytes: Uint8Array }): SoundboardSound | null {
      const format = sniffSoundFormat(bytes);
      if (!format) return null;
      // Twelve digits: shorter than any Discord ID, so the two never collide.
      let id = "";
      do id = String(randomInt(100_000_000_000, 1_000_000_000_000));
      while (sounds.some((sound) => sound.id === id));
      const stored: StoredSound = { id, name, volume: 1, emoji, emojiUrl: null, custom: true, format };
      writeSound(stored, bytes);
      save([...sounds, stored].sort(byName));
      const { format: _format, ...sound } = stored;
      return sound;
    },
    /** Deletes an uploaded effect. Imported ones only leave through a new import. */
    remove(id: string) {
      const target = sounds.find((sound) => sound.id === id && sound.custom);
      if (!target) return false;
      save(sounds.filter((sound) => sound !== target));
      deleteFile(fileName(target));
      return true;
    },
    /**
     * Replaces the effects imported from Discord with its current ones; uploaded
     * effects stay. A sound that cannot be downloaded keeps the copy already stored, and nothing changes when none works.
     */
    async replace(source: SourceSound[], download: (soundId: string) => Promise<Uint8Array>) {
      mkdirSync(directory, { recursive: true });
      const next: StoredSound[] = [];
      const failed: string[] = [];
      let downloaded = 0;
      const importOne = async (sound: SourceSound) => {
        try {
          const bytes = await download(sound.id);
          const format = sniffSoundFormat(bytes);
          if (!format || bytes.byteLength > MAX_SOUND_BYTES) throw new Error("Arquivo de áudio não reconhecido.");
          const stored = { ...sound, format };
          writeSound(stored, bytes);
          next.push(stored);
          downloaded += 1;
        } catch (error) {
          console.warn(`Não foi possível importar o efeito sonoro ${sound.id}.`, error);
          failed.push(sound.name);
          const previous = sounds.find((candidate) => candidate.id === sound.id);
          if (previous && existsSync(join(directory, fileName(previous)))) next.push({ ...sound, format: previous.format });
        }
      };
      for (let index = 0; index < source.length; index += PARALLEL_DOWNLOADS) {
        await Promise.all(source.slice(index, index + PARALLEL_DOWNLOADS).map(importOne));
      }
      if (downloaded === 0) throw new Error("Nenhum efeito sonoro pôde ser baixado. Nada foi alterado.");
      // Read now, so an effect uploaded during the downloads is kept too.
      next.push(...sounds.filter((sound) => sound.custom));
      next.sort(byName);
      save(next);
      const kept = new Set(next.map(fileName));
      for (const entry of readdirSync(directory)) {
        if (!kept.has(entry)) deleteFile(entry);
      }
      return { imported: downloaded, total: next.length, failed };
    },
  };
}

export type SoundboardStore = ReturnType<typeof createSoundboardStore>;

type SoundboardRouterOptions = {
  store: SoundboardStore;
  /** Whether the request comes from a signed-in Discord account. */
  isSignedIn: (request: express.Request) => boolean;
  /** Allows the owner to upload and delete effects; otherwise answers the request itself. */
  authorizeManage: (request: express.Request, response: express.Response) => boolean;
  /** Allows the owner to read that guild; otherwise answers the request itself. */
  authorizeImport: (request: express.Request, response: express.Response, guildId: string) => boolean;
  /** Discord's raw soundboard answer for a guild. */
  fetchGuildSounds: (guildId: string) => Promise<unknown>;
  download?: (soundId: string) => Promise<Uint8Array>;
  /** Tells connected clients about the new list. */
  onUpdate: (sounds: SoundboardSound[]) => void;
};

/** Serves the stored sounds to signed-in members; the owner imports, uploads and deletes them. */
export function createSoundboardRouter({ store, isSignedIn, authorizeManage, authorizeImport, fetchGuildSounds, download = downloadDiscordSound, onUpdate }: SoundboardRouterOptions) {
  const router = express.Router();
  let importing = false;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_SOUND_BYTES, files: 1, fields: 2, fieldSize: 256 },
  }).single("file");

  router.post("/api/soundboard/sounds", (request, response) => {
    // Checked before reading the body, so nobody else can make the server buffer files.
    if (!authorizeManage(request, response)) return;
    upload(request, response, (uploadError) => {
      if (uploadError) {
        const tooBig = uploadError instanceof multer.MulterError && uploadError.code === "LIMIT_FILE_SIZE";
        response.status(tooBig ? 413 : 400).json({ error: tooBig ? "O efeito excede o limite de 1 MB." : "Envio de efeito inválido." });
        return;
      }
      const { name, emoji } = parsePayload(soundboardUploadSchema, request.body);
      if (!request.file || !name) {
        response.status(400).json({ error: "Escolha um arquivo e dê um nome ao efeito." });
        return;
      }
      if (store.isFull()) {
        response.status(409).json({ error: "O limite de efeitos foi atingido. Apague algum antes de enviar outro." });
        return;
      }
      try {
        const sound = store.add({ name, emoji: emoji || null, bytes: request.file.buffer });
        if (!sound) {
          response.status(415).json({ error: "Envie um arquivo MP3, OGG ou WAV." });
          return;
        }
        onUpdate(store.list());
        response.status(201).json({ sound });
      } catch (error) {
        console.error("Não foi possível salvar o efeito sonoro.", error);
        response.status(500).json({ error: "Não foi possível salvar o efeito." });
      }
    });
  });

  router.delete("/api/soundboard/sounds/:soundId", (request, response) => {
    if (!authorizeManage(request, response)) return;
    if (!store.remove(String(request.params.soundId ?? ""))) {
      response.status(404).json({ error: "Esse efeito não existe ou veio do Discord." });
      return;
    }
    onUpdate(store.list());
    response.status(204).end();
  });

  router.get("/api/soundboard/sounds/:soundId/audio", (request, response) => {
    if (!isSignedIn(request)) {
      response.status(401).json({ error: "Entre com Discord para ouvir os efeitos." });
      return;
    }
    const file = store.file(String(request.params.soundId ?? ""));
    if (!file) {
      response.status(404).end();
      return;
    }
    response.sendFile(file.name, {
      root: store.directory,
      cacheControl: false,
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${file.name}"`,
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cache-Control": "private, max-age=86400",
      },
    }, (error) => {
      if (error && !response.headersSent) response.status(404).end();
    });
  });

  async function guildSounds(request: express.Request, response: express.Response) {
    const { guildId } = parsePayload(soundboardImportSchema, request.body);
    if (!authorizeImport(request, response, guildId)) return null;
    const sounds = parseDiscordSounds(await fetchGuildSounds(guildId));
    if (sounds.length === 0) {
      // Importing an empty list would erase the soundboard.
      response.status(404).json({ error: "Esse servidor não tem efeitos sonoros." });
      return null;
    }
    return sounds;
  }

  const failure = (response: express.Response, error: unknown) => {
    response.status(502).json({ error: error instanceof Error ? error.message : "Não foi possível consultar os efeitos sonoros." });
  };

  router.post("/api/discord/soundboard/preview", async (request, response) => {
    try {
      const sounds = await guildSounds(request, response);
      if (sounds) response.json({ sounds });
    } catch (error) {
      failure(response, error);
    }
  });

  router.post("/api/discord/soundboard/apply", async (request, response) => {
    if (parsePayload(soundboardImportSchema, request.body).confirmation !== "IMPORTAR EFEITOS") {
      response.status(400).json({ error: "Confirmação de importação ausente." });
      return;
    }
    if (importing) {
      response.status(409).json({ error: "Já existe uma importação de efeitos em andamento." });
      return;
    }
    importing = true;
    try {
      const sounds = await guildSounds(request, response);
      if (!sounds) return;
      const result = await store.replace(sounds, download);
      onUpdate(store.list());
      response.json(result);
    } catch (error) {
      failure(response, error);
    } finally {
      importing = false;
    }
  });

  return router;
}

type SoundboardHandlerDependencies = {
  io: Server;
  members: Map<string, Member>;
  store: SoundboardStore;
  isAfkChannel: (channelId: string) => boolean;
};

/** Plays a sound for everyone in the sender's voice room, with Discord's rules for who may. */
export function registerSoundboardHandlers(socket: Socket, { io, members, store, isAfkChannel }: SoundboardHandlerDependencies) {
  let lastPlayedAt = 0;

  socket.on("soundboard:play", (payload: unknown, acknowledge?: unknown) => {
    const reply = (result: ChatAck) => {
      if (typeof acknowledge === "function") acknowledge(result);
    };
    const { soundId } = parsePayload(soundboardPlaySchema, payload);
    const member = members.get(socket.id);
    if (!member?.voiceChannelId) return reply({ ok: false, error: "Entre em uma sala de voz para usar os efeitos." });
    if (isAfkChannel(member.voiceChannelId)) return reply({ ok: false, error: "O canal de ausentes não tem efeitos sonoros." });
    if (member.serverMuted || member.serverDeafened) return reply({ ok: false, error: "O servidor silenciou você." });
    if (member.deafened || !member.micEnabled) return reply({ ok: false, error: "Ligue o microfone e o áudio para usar os efeitos." });
    if (!store.has(soundId)) return reply({ ok: false, error: "Esse efeito não existe mais." });
    const now = Date.now();
    if (now - lastPlayedAt < PLAY_COOLDOWN_MS) return reply({ ok: false, error: "Aguarde um instante antes do próximo efeito." });
    lastPlayedAt = now;
    member.lastActiveAt = now;
    io.to(`voice:${member.voiceChannelId}`).emit("soundboard:played", { soundId, peerId: socket.id });
    reply({ ok: true });
  });
}
