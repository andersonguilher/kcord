import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32 } from "node:zlib";
import express from "express";
import { z } from "zod";
import {
  VOICE_SAMPLE_MAX_BYTES,
  VOICE_SAMPLE_MAX_RATE,
  VOICE_SAMPLE_MAX_SECONDS,
  VOICE_SAMPLE_SECONDS,
  type VoiceSampleAdminEntry,
  type VoiceSampleConsent,
  type VoiceSampleStatus,
} from "../shared/voice-sample.ts";
import type { AppStateStore } from "./app-state.ts";

const STATE_KEY = "voice-samples";
const REFUSALS_FORGOTTEN_KEY = "voice-samples-refusals-forgotten";

/** One member's decision and sample, keyed by the immutable Discord user ID. */
type VoiceSampleRecord = {
  consent: VoiceSampleConsent;
  decidedAt: string;
  /**
   * Set on every answer given since the invitation was reworded. A decline
   * without it came from the old dialog and is asked about once more.
   */
  final?: boolean;
  displayName: string;
  file?: string;
  seconds?: number;
  recordedAt?: string;
  /** Only the count: the audio stays in the member's app until the sample is complete. */
  progressSeconds?: number;
};

export type VoiceSampleIdentity = { discordUserId: string; displayName: string };

const consentSchema = z.object({ accepted: z.boolean() });
const progressSchema = z.object({ seconds: z.number().min(0).max(VOICE_SAMPLE_MAX_SECONDS) });
const discordIdPattern = /^\d{1,20}$/;

/** The audio described by a WAV file's header, or null when it is not 16-bit mono PCM. */
export function readWavInfo(bytes: Uint8Array): { sampleRate: number; seconds: number } | null {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let format: { channels: number; sampleRate: number; bits: number; audioFormat: number } | null = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.length) {
      format = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      if (format?.audioFormat !== 1 || format.channels !== 1 || format.bits !== 16) return null;
      if (format.sampleRate < 8000 || format.sampleRate > VOICE_SAMPLE_MAX_RATE) return null;
      // The data must be all there: a truncated upload is refused, not padded.
      if (body + size > bytes.length || size % 2 !== 0) return null;
      return { sampleRate: format.sampleRate, seconds: size / 2 / format.sampleRate };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

/**
 * The member's name as a file name: letters, digits, spaces, dots, dashes and
 * underscores, never a path, never empty.
 */
export function voiceSampleFileStem(displayName: string) {
  const stem = displayName
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} ._-]+/gu, "_")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 60)
    .trim();
  return stem || "usuario";
}

/**
 * Voice samples donated to the SkyHub project. Decisions live in the database;
 * each sample is `directory/<display name>.wav`, with the Discord ID appended only
 * when two members share a name. Records stay linked by Discord ID, never by name.
 */
export function createVoiceSampleStore(state: AppStateStore, directory: string) {
  mkdirSync(directory, { recursive: true });
  const records = (): Record<string, VoiceSampleRecord> => {
    const stored = state.get<Record<string, VoiceSampleRecord>>(STATE_KEY);
    return stored && typeof stored === "object" ? stored : {};
  };
  const save = (all: Record<string, VoiceSampleRecord>) => state.set(STATE_KEY, all);

  const removeFile = (file: string | undefined) => {
    if (!file) return;
    const path = join(directory, file);
    if (existsSync(path)) unlinkSync(path);
  };

  const status = (discordUserId: string): VoiceSampleStatus => {
    const record = records()[discordUserId];
    return {
      consent: record?.consent ?? null,
      seconds: record?.file ? record.seconds ?? null : null,
      askAgain: record?.consent === "declined" && !record.final,
    };
  };

  return {
    status,

    /**
     * Once: forgets the refusals given to the old invitation, so every member is
     * asked again with the terms. Samples and acceptances are kept. Returns how many
     * refusals were forgotten.
     */
    forgetRefusals(): number {
      if (state.get<boolean>(REFUSALS_FORGOTTEN_KEY)) return 0;
      const all = records();
      let forgotten = 0;
      for (const [id, record] of Object.entries(all)) {
        if (record.consent !== "declined") continue;
        removeFile(record.file);
        delete all[id];
        forgotten += 1;
      }
      save(all);
      state.set(REFUSALS_FORGOTTEN_KEY, true);
      return forgotten;
    },

    /** Every member who answered, samples first and then by name, for the owner. */
    list(): VoiceSampleAdminEntry[] {
      return Object.entries(records())
        .map(([discordUserId, record]) => {
          const file = record.file && existsSync(join(directory, record.file)) ? record.file : null;
          return {
            discordUserId,
            displayName: record.displayName,
            consent: record.consent,
            decidedAt: record.decidedAt,
            file,
            seconds: file ? record.seconds ?? null : null,
            recordedAt: file ? record.recordedAt ?? null : null,
            progressSeconds: file ? null : record.progressSeconds ?? null,
          };
        })
        .sort((a, b) => Number(Boolean(b.file)) - Number(Boolean(a.file)) || a.displayName.localeCompare(b.displayName, "pt-BR"));
    },

    /** The stored sample of one member, or null when there is none. */
    sample(discordUserId: string): { file: string; path: string } | null {
      const file = records()[discordUserId]?.file;
      if (!file) return null;
      const path = join(directory, file);
      return existsSync(path) ? { file, path } : null;
    },

    /** Saves the decision; declining also deletes a sample already sent. */
    decide(identity: VoiceSampleIdentity, consent: VoiceSampleConsent): VoiceSampleStatus {
      const all = records();
      const previous = all[identity.discordUserId];
      if (consent === "declined") removeFile(previous?.file);
      all[identity.discordUserId] = consent === "declined"
        ? { consent, decidedAt: new Date().toISOString(), final: true, displayName: identity.displayName }
        : { ...previous, consent, decidedAt: new Date().toISOString(), final: true, displayName: identity.displayName };
      save(all);
      return status(identity.discordUserId);
    },

    /** Notes how much speech the member's app holds; ignored once there is nothing pending. */
    progress(discordUserId: string, seconds: number) {
      const all = records();
      const record = all[discordUserId];
      if (record?.consent !== "accepted" || record.file) return;
      all[discordUserId] = { ...record, progressSeconds: Math.min(VOICE_SAMPLE_SECONDS, Math.floor(seconds)) };
      save(all);
    },

    /** Keeps the sample under the member's current name, replacing a previous one. */
    store(identity: VoiceSampleIdentity, wav: Uint8Array, seconds: number): VoiceSampleStatus {
      const all = records();
      const record = all[identity.discordUserId];
      if (record?.consent !== "accepted") throw new Error("Consentimento ausente.");
      const stem = voiceSampleFileStem(identity.displayName);
      const taken = Object.entries(all).some(([id, other]) => id !== identity.discordUserId && other.file?.toLowerCase() === `${stem}.wav`.toLowerCase());
      const file = taken ? `${stem}-${identity.discordUserId}.wav` : `${stem}.wav`;
      const temporary = join(directory, `.${identity.discordUserId}.uploading`);
      writeFileSync(temporary, wav, { mode: 0o600 });
      renameSync(temporary, join(directory, file));
      if (record.file && record.file !== file) removeFile(record.file);
      const { progressSeconds: _progress, ...kept } = record;
      all[identity.discordUserId] = { ...kept, displayName: identity.displayName, file, seconds: Math.round(seconds * 10) / 10, recordedAt: new Date().toISOString() };
      save(all);
      return status(identity.discordUserId);
    },
  };
}

export type VoiceSampleStore = ReturnType<typeof createVoiceSampleStore>;

type VoiceSampleRouterDependencies = {
  store: VoiceSampleStore;
  identify: (request: express.Request) => VoiceSampleIdentity | null;
  /** Only the community owner lists and downloads the samples. */
  isOwner: (request: express.Request) => boolean;
};

/** `Content-Disposition` for a download whose name may carry accents. */
function attachment(file: string) {
  const ascii = file.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file)}`;
}

/**
 * Writes the files as an uncompressed ZIP (WAV barely compresses), one file in
 * memory at a time. Names are flagged UTF-8 so accents survive.
 */
async function writeZip(response: express.Response, files: { file: string; path: string }[]) {
  const central: Buffer[] = [];
  let offset = 0;
  const write = (chunk: Buffer) => new Promise<void>((resolve, reject) => {
    offset += chunk.length;
    if (response.write(chunk)) resolve();
    else {
      response.once("drain", resolve);
      response.once("close", () => reject(new Error("download cancelado")));
    }
  });
  for (const { file, path } of files) {
    let data: Buffer;
    try {
      data = readFileSync(path);
    } catch {
      continue;
    }
    const name = Buffer.from(file, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    await write(Buffer.concat([local, name]));
    await write(data);
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  await write(directory);
  await write(end);
  response.end();
}

export function createVoiceSampleRouter({ store, identify, isOwner }: VoiceSampleRouterDependencies) {
  const router = express.Router();

  const member = (request: express.Request, response: express.Response) => {
    const identity = identify(request);
    if (!identity || !discordIdPattern.test(identity.discordUserId)) {
      response.status(401).json({ error: "Entre com o Discord para participar." });
      return null;
    }
    return identity;
  };

  router.get("/api/voice-sample", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    response.setHeader("Cache-Control", "no-store");
    response.json(store.status(identity.discordUserId));
  });

  router.post("/api/voice-sample/consent", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    const parsed = consentSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Resposta inválida." });
      return;
    }
    response.json(store.decide(identity, parsed.data.accepted ? "accepted" : "declined"));
  });

  router.post("/api/voice-sample/progress", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    const parsed = progressSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Progresso inválido." });
      return;
    }
    store.progress(identity.discordUserId, parsed.data.seconds);
    response.status(204).end();
  });

  router.put(
    "/api/voice-sample",
    express.raw({ type: "audio/wav", limit: VOICE_SAMPLE_MAX_BYTES, inflate: false }),
    (request, response) => {
      const identity = member(request, response);
      if (!identity) return;
      const current = store.status(identity.discordUserId);
      if (current.consent !== "accepted") {
        response.status(403).json({ error: "Você não autorizou o envio da sua voz." });
        return;
      }
      if (current.seconds !== null) {
        response.status(409).json({ error: "Sua amostra de voz já foi enviada." });
        return;
      }
      const body: unknown = request.body;
      const info = Buffer.isBuffer(body) ? readWavInfo(body) : null;
      // A little under the minimum is tolerated for rounding in the client's count.
      if (!Buffer.isBuffer(body) || !info || info.seconds < VOICE_SAMPLE_SECONDS - 1 || info.seconds > VOICE_SAMPLE_MAX_SECONDS) {
        response.status(400).json({ error: `Envie um WAV mono de 16 bits com ${VOICE_SAMPLE_SECONDS} a ${VOICE_SAMPLE_MAX_SECONDS} segundos.` });
        return;
      }
      response.json(store.store(identity, body, info.seconds));
    },
  );

  /** Withdraws the consent and deletes the sample. */
  router.delete("/api/voice-sample", (request, response) => {
    const identity = member(request, response);
    if (!identity) return;
    response.json(store.decide(identity, "declined"));
  });

  const owner = (request: express.Request, response: express.Response) => {
    if (!identify(request)) {
      response.status(401).json({ error: "Entre com sua conta Discord para continuar." });
      return false;
    }
    if (!isOwner(request)) {
      response.status(403).json({ error: "Somente o proprietário do KCord vê as amostras de voz." });
      return false;
    }
    response.setHeader("Cache-Control", "no-store");
    return true;
  };

  router.get("/api/admin/voice-samples", (request, response) => {
    if (!owner(request, response)) return;
    response.json({ samples: store.list() });
  });

  // Registered before the per-member route so "all" is never read as an ID.
  router.get("/api/admin/voice-samples/all.zip", (request, response) => {
    if (!owner(request, response)) return;
    const files = store.list().flatMap((entry) => {
      const sample = store.sample(entry.discordUserId);
      return sample ? [sample] : [];
    });
    if (files.length === 0) {
      response.status(404).json({ error: "Nenhuma amostra de voz recebida ainda." });
      return;
    }
    response.setHeader("Content-Type", "application/zip");
    response.setHeader("Content-Disposition", attachment(`amostras-de-voz-${new Date().toISOString().slice(0, 10)}.zip`));
    response.setHeader("X-Content-Type-Options", "nosniff");
    writeZip(response, files).catch((error: unknown) => {
      console.warn("Não foi possível enviar o ZIP das amostras de voz.", error);
      response.destroy();
    });
  });

  router.get("/api/admin/voice-samples/:discordUserId", (request, response) => {
    if (!owner(request, response)) return;
    const discordUserId = String(request.params.discordUserId);
    const sample = discordIdPattern.test(discordUserId) ? store.sample(discordUserId) : null;
    if (!sample) {
      response.status(404).json({ error: "Amostra de voz não encontrada." });
      return;
    }
    // Always an attachment; the panel's player still plays it.
    response.setHeader("Content-Type", "audio/wav");
    response.setHeader("Content-Disposition", attachment(sample.file));
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.sendFile(resolve(sample.path), { headers: { "Content-Type": "audio/wav" } }, (error) => {
      if (error && !response.headersSent) response.status(404).json({ error: "Amostra de voz não encontrada." });
    });
  });

  return router;
}
