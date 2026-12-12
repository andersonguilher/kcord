import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { AppStateStore } from "../server/app-state.ts";
import { createVoiceSampleStore, readWavInfo, voiceSampleFileStem } from "../server/voice-samples.ts";
import { downsampleVoice, encodeVoiceSampleWav, quietestCut } from "../src/lib/voiceSample.ts";

const toBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const tone = (seconds: number, rate = 48_000) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => Math.sin(i / 10) * 0.5);

describe("voice sample WAV", () => {
  it("joins phrases with pauses into a WAV the server accepts", async () => {
    const wav = await toBytes(encodeVoiceSampleWav([tone(30), tone(31)], 48_000));
    const info = readWavInfo(wav);
    expect(info?.sampleRate).toBe(48_000);
    // 61 s of speech plus one 0.25 s pause.
    expect(info?.seconds).toBeCloseTo(61.25, 5);
  });

  it("fades the phrase edges so joins do not click", async () => {
    const wav = await toBytes(encodeVoiceSampleWav([Float32Array.from({ length: 4800 }, () => 1)], 48_000));
    const view = new DataView(wav.buffer);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(44 + 2400 * 2, true)).toBe(0x7fff);
  });

  it("refuses anything that is not complete 16-bit mono PCM", async () => {
    const wav = await toBytes(encodeVoiceSampleWav([tone(1)], 48_000));
    expect(readWavInfo(wav.slice(0, wav.length - 10))).toBeNull();
    const stereo = wav.slice();
    new DataView(stereo.buffer).setUint16(22, 2, true);
    expect(readWavInfo(stereo)).toBeNull();
    const tooFast = wav.slice();
    new DataView(tooFast.buffer).setUint32(24, 96_000, true);
    expect(readWavInfo(tooFast)).toBeNull();
    expect(readWavInfo(new TextEncoder().encode("OggS not a wav at all, just some bytes here"))).toBeNull();
  });
});

describe("voice sample rate", () => {
  it("brings a 192 kHz microphone down to the 48 kHz the server accepts", () => {
    const high = tone(2, 192_000);
    const low = downsampleVoice(high, 192_000, 48_000);
    expect(low.length).toBe(96_000);
    // Each output sample is the average of the four it replaces.
    expect(low[10]).toBeCloseTo((high[40] + high[41] + high[42] + high[43]) / 4, 6);
    expect(downsampleVoice(tone(1, 44_100), 44_100, 48_000).length).toBe(44_100);
    expect(downsampleVoice(tone(1, 88_200), 88_200, 48_000).length).toBe(48_000);
  });
});

describe("cutting speech that never pauses", () => {
  it("cuts at the pause between words, and near the end of steady sound", () => {
    const speech = new Float32Array(5 * 48_000).fill(0.5);
    speech.fill(0.01, 4 * 48_000, 4.1 * 48_000);
    expect(quietestCut(speech, 48_000) / 48_000).toBeGreaterThan(4);
    expect(quietestCut(speech, 48_000) / 48_000).toBeLessThan(4.1);
    expect(quietestCut(new Float32Array(5 * 48_000).fill(0.5), 48_000) / 48_000).toBeGreaterThan(4.9);
  });
});

describe("voice sample file names", () => {
  it("keeps the member's name but never a path", () => {
    expect(voiceSampleFileStem("João Silva")).toBe("João Silva");
    expect(voiceSampleFileStem("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(voiceSampleFileStem("a\\b:c*?")).toBe("a_b_c_");
    expect(voiceSampleFileStem("  ...  ")).toBe("usuario");
    expect(voiceSampleFileStem("x".repeat(200))).toHaveLength(60);
  });
});

describe("voice sample store", () => {
  let directory = "";
  let state: AppStateStore | null = null;
  afterEach(() => {
    state?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  const setup = () => {
    directory = mkdtempSync(join(tmpdir(), "kcord-voice-sample-"));
    state = new AppStateStore(":memory:");
    return createVoiceSampleStore(state, join(directory, "samples"));
  };
  const wav = new Uint8Array([1, 2, 3]);

  it("stores nothing without consent and deletes the file when consent is withdrawn", () => {
    const store = setup();
    const ana = { discordUserId: "100", displayName: "Ana" };
    expect(store.status("100")).toEqual({ consent: null, seconds: null, askAgain: false });
    expect(() => store.store(ana, wav, 60)).toThrow();
    store.decide(ana, "accepted");
    expect(store.store(ana, wav, 61.234)).toEqual({ consent: "accepted", seconds: 61.2, askAgain: false });
    expect(readdirSync(join(directory, "samples"))).toEqual(["Ana.wav"]);
    expect(store.decide(ana, "declined")).toEqual({ consent: "declined", seconds: null, askAgain: false });
    expect(existsSync(join(directory, "samples", "Ana.wav"))).toBe(false);
  });

  it("asks once more those who declined the old invitation, and never again", () => {
    const store = setup();
    // A decline saved before answers were marked final.
    state?.set("voice-samples", { 200: { consent: "declined", decidedAt: "2026-12-04T13:39:12.686Z", displayName: "Gaspar" } });
    expect(store.status("200")).toEqual({ consent: "declined", seconds: null, askAgain: true });
    const gaspar = { discordUserId: "200", displayName: "Gaspar" };
    expect(store.decide(gaspar, "declined")).toEqual({ consent: "declined", seconds: null, askAgain: false });
    // A new member who declines is not asked again either.
    expect(store.decide({ discordUserId: "300", displayName: "Bia" }, "declined").askAgain).toBe(false);
  });

  it("adds the Discord ID only when two members share a name", () => {
    const store = setup();
    const first = { discordUserId: "100", displayName: "Ana" };
    const second = { discordUserId: "200", displayName: "ana" };
    store.decide(first, "accepted");
    store.decide(second, "accepted");
    store.store(first, wav, 60);
    store.store(second, wav, 60);
    expect(readdirSync(join(directory, "samples")).sort()).toEqual(["Ana.wav", "ana-200.wav"]);
  });
});

describe("voice sample routes", () => {
  let directory = "";
  let state: AppStateStore | null = null;
  let server: import("node:http").Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
    state?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  // The signed-in member is named by the test's cookie, as the real server does with sessions.
  const listen = async () => {
    const { default: express } = await import("express");
    const { createVoiceSampleRouter } = await import("../server/voice-samples.ts");
    directory = mkdtempSync(join(tmpdir(), "kcord-voice-routes-"));
    state = new AppStateStore(":memory:");
    const store = createVoiceSampleStore(state, join(directory, "samples"));
    const app = express();
    app.use(express.json({ limit: "32kb", inflate: false }));
    app.use(createVoiceSampleRouter({
      store,
      identify: (request) => request.headers.cookie === "member=ana" ? { discordUserId: "100", displayName: "Ana Souza" }
        : request.headers.cookie === "member=owner" ? { discordUserId: "900", displayName: "Dono" } : null,
      isOwner: (request) => request.headers.cookie === "member=owner",
    }));
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    const address = server?.address();
    if (!address || typeof address === "string") throw new Error("server did not start");
    return `http://127.0.0.1:${address.port}`;
  };
  const ana = { cookie: "member=ana" };

  it("asks for a sign-in, then consent, before taking a sample", async () => {
    const base = await listen();
    const body = await toBytes(encodeVoiceSampleWav([tone(60.5)], 48_000));
    const upload = (headers: Record<string, string>) => fetch(`${base}/api/voice-sample`, { method: "PUT", body, headers: { "Content-Type": "audio/wav", ...headers } });

    expect((await fetch(`${base}/api/voice-sample`)).status).toBe(401);
    expect((await upload({})).status).toBe(401);
    expect(await (await fetch(`${base}/api/voice-sample`, { headers: ana })).json()).toEqual({ consent: null, seconds: null, askAgain: false });
    expect((await upload(ana)).status).toBe(403);

    const consent = await fetch(`${base}/api/voice-sample/consent`, { method: "POST", body: JSON.stringify({ accepted: true }), headers: { ...ana, "Content-Type": "application/json" } });
    expect(await consent.json()).toEqual({ consent: "accepted", seconds: null, askAgain: false });

    const saved = await upload(ana);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ consent: "accepted", seconds: 60.5, askAgain: false });
    expect(readdirSync(join(directory, "samples"))).toEqual(["Ana Souza.wav"]);
    // A second upload does not overwrite the sample.
    expect((await upload(ana)).status).toBe(409);

    const withdrawn = await fetch(`${base}/api/voice-sample`, { method: "DELETE", headers: ana });
    expect(await withdrawn.json()).toEqual({ consent: "declined", seconds: null, askAgain: false });
    expect(readdirSync(join(directory, "samples"))).toEqual([]);
  });

  it("refuses samples shorter than the minimum", async () => {
    const base = await listen();
    await fetch(`${base}/api/voice-sample/consent`, { method: "POST", body: JSON.stringify({ accepted: true }), headers: { ...ana, "Content-Type": "application/json" } });
    const short = await toBytes(encodeVoiceSampleWav([tone(30)], 48_000));
    const response = await fetch(`${base}/api/voice-sample`, { method: "PUT", body: short, headers: { ...ana, "Content-Type": "audio/wav" } });
    expect(response.status).toBe(400);
    const bad = await fetch(`${base}/api/voice-sample/consent`, { method: "POST", body: JSON.stringify({ accepted: "sim" }), headers: { ...ana, "Content-Type": "application/json" } });
    expect(bad.status).toBe(400);
  });

  it("lets only the owner list, play and download the samples", async () => {
    const base = await listen();
    const owner = { cookie: "member=owner" };
    const body = await toBytes(encodeVoiceSampleWav([tone(60.5)], 48_000));
    await fetch(`${base}/api/voice-sample/consent`, { method: "POST", body: JSON.stringify({ accepted: true }), headers: { ...ana, "Content-Type": "application/json" } });

    expect((await fetch(`${base}/api/admin/voice-samples`)).status).toBe(401);
    expect((await fetch(`${base}/api/admin/voice-samples`, { headers: ana })).status).toBe(403);
    expect((await fetch(`${base}/api/admin/voice-samples/100`, { headers: ana })).status).toBe(403);
    expect((await fetch(`${base}/api/admin/voice-samples/all.zip`, { headers: ana })).status).toBe(403);
    // Consent given, nothing recorded yet.
    const pending = await (await fetch(`${base}/api/admin/voice-samples`, { headers: owner })).json() as { samples: { consent: string; file: string | null }[] };
    expect(pending.samples).toMatchObject([{ consent: "accepted", file: null }]);
    expect((await fetch(`${base}/api/admin/voice-samples/all.zip`, { headers: owner })).status).toBe(404);

    await fetch(`${base}/api/voice-sample`, { method: "PUT", body, headers: { ...ana, "Content-Type": "audio/wav" } });
    const listed = await (await fetch(`${base}/api/admin/voice-samples`, { headers: owner })).json() as { samples: unknown[] };
    expect(listed.samples).toMatchObject([{ discordUserId: "100", displayName: "Ana Souza", consent: "accepted", file: "Ana Souza.wav", seconds: 60.5 }]);

    const single = await fetch(`${base}/api/admin/voice-samples/100`, { headers: owner });
    expect(single.status).toBe(200);
    expect(single.headers.get("content-disposition")).toContain("attachment");
    expect(single.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await single.arrayBuffer())).toEqual(body);
    expect((await fetch(`${base}/api/admin/voice-samples/..%2F..%2Fetc`, { headers: owner })).status).toBe(404);
    expect((await fetch(`${base}/api/admin/voice-samples/555`, { headers: owner })).status).toBe(404);

    const zip = await fetch(`${base}/api/admin/voice-samples/all.zip`, { headers: owner });
    expect(zip.status).toBe(200);
    expect(zip.headers.get("content-type")).toBe("application/zip");
    const archive = Buffer.from(await zip.arrayBuffer());
    // One stored entry: local header, the name, then the WAV unchanged; then the directory.
    expect(archive.readUInt32LE(0)).toBe(0x04034b50);
    const nameLength = archive.readUInt16LE(26);
    expect(archive.subarray(30, 30 + nameLength).toString("utf8")).toBe("Ana Souza.wav");
    expect(archive.readUInt32LE(14)).toBe(crc32(Buffer.from(body)));
    expect(new Uint8Array(archive.subarray(30 + nameLength, 30 + nameLength + body.length))).toEqual(body);
    const end = archive.subarray(archive.length - 22);
    expect(end.readUInt32LE(0)).toBe(0x06054b50);
    expect(end.readUInt16LE(10)).toBe(1);
    expect(archive.readUInt32LE(end.readUInt32LE(16))).toBe(0x02014b50);
    // Builds and moves a real minute of audio several times.
  }, 20_000);
});
