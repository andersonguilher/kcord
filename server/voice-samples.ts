import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import { z } from "zod";
import {
  VOICE_SAMPLE_MAX_BYTES,
  VOICE_SAMPLE_MAX_RATE,
  VOICE_SAMPLE_MAX_SECONDS,
  VOICE_SAMPLE_SECONDS,
  type VoiceSampleConsent,
  type VoiceSampleStatus,
} from "../shared/voice-sample.ts";
import type { AppStateStore } from "./app-state.ts";

const STATE_KEY = "voice-samples";

/** One member's decision and sample, keyed by the immutable Discord user ID. */
type VoiceSampleRecord = {
  consent: VoiceSampleConsent;
  decidedAt: string;
  displayName: string;
  file?: string;
  seconds?: number;
  recordedAt?: string;
};

export type VoiceSampleIdentity = { discordUserId: string; displayName: string };

const consentSchema = z.object({ accepted: z.boolean() });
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
    return { consent: record?.consent ?? null, seconds: record?.file ? record.seconds ?? null : null };
  };

  return {
    status,

    /** Saves the decision; declining also deletes a sample already sent. */
    decide(identity: VoiceSampleIdentity, consent: VoiceSampleConsent): VoiceSampleStatus {
      const all = records();
      const previous = all[identity.discordUserId];
      if (consent === "declined") removeFile(previous?.file);
      all[identity.discordUserId] = consent === "declined"
        ? { consent, decidedAt: new Date().toISOString(), displayName: identity.displayName }
        : { ...previous, consent, decidedAt: new Date().toISOString(), displayName: identity.displayName };
      save(all);
      return status(identity.discordUserId);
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
      all[identity.discordUserId] = { ...record, displayName: identity.displayName, file, seconds: Math.round(seconds * 10) / 10, recordedAt: new Date().toISOString() };
      save(all);
      return status(identity.discordUserId);
    },
  };
}

export type VoiceSampleStore = ReturnType<typeof createVoiceSampleStore>;

type VoiceSampleRouterDependencies = {
  store: VoiceSampleStore;
  identify: (request: express.Request) => VoiceSampleIdentity | null;
};

export function createVoiceSampleRouter({ store, identify }: VoiceSampleRouterDependencies) {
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

  return router;
}
