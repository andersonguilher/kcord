// Real-browser check of the voice sample when the voice gate never closes: a member
// whose microphone picks up constant sound must still make progress, survive a reload
// and end up with a sample on the server. Uses an isolated server and a fake
// microphone; needs `npm run build` and Edge or Chrome. Takes about a minute and a half.
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const repo = process.cwd();
const port = Number(process.env.KCORD_VOICE_SAMPLE_TEST_PORT ?? 3332);
const url = `http://127.0.0.1:${port}`;
const secret = "voice-sample-test-secret";
const ownerId = "111111111111111111";
const work = mkdtempSync(join(tmpdir(), "kcord-voice-sample-smoke-"));
mkdirSync(join(work, "data"));
cpSync(join(repo, "dist"), join(work, "dist"), { recursive: true });
writeFileSync(join(work, "data", "auth-sessions.json"), JSON.stringify([{
  id: "ana-session", purpose: "login", kafcordUserId: `user-${ownerId}`, memberships: [], guilds: [],
  user: { id: ownerId, username: "ana", global_name: "Ana", avatar: null }, expiresAt: Date.now() + 3_600_000,
}]));
writeFileSync(join(work, "data", "community.json"), JSON.stringify({
  name: "KCord", categories: [], roles: [],
  textChannels: [{ id: "geral", name: "geral", description: "x", categoryId: null, position: 0 }],
  voiceChannels: [{ id: "cafe", name: "Café aberto", categoryId: null, position: 0 }],
}));

// Ten seconds of a steady 220 Hz tone, looped by the browser: the gate opens and stays open.
const rate = 48_000;
const tone = Buffer.alloc(44 + rate * 10 * 2);
tone.write("RIFF", 0); tone.writeUInt32LE(tone.length - 8, 4); tone.write("WAVEfmt ", 8);
tone.writeUInt32LE(16, 16); tone.writeUInt16LE(1, 20); tone.writeUInt16LE(1, 22);
tone.writeUInt32LE(rate, 24); tone.writeUInt32LE(rate * 2, 28); tone.writeUInt16LE(2, 32); tone.writeUInt16LE(16, 34);
tone.write("data", 36); tone.writeUInt32LE(tone.length - 44, 40);
for (let i = 0; i < rate * 10; i += 1) tone.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 220 / rate) * 8000), 44 + i * 2);
const microphone = join(work, "microphone.wav");
writeFileSync(microphone, tone);

const server = spawn(process.execPath, [join(repo, "node_modules/tsx/dist/cli.mjs"), join(repo, "server/index.ts")], {
  cwd: work,
  env: {
    ...process.env, PORT: String(port), HOST: "127.0.0.1", SESSION_SECRET: secret,
    DISCORD_CLIENT_ID: "x", DISCORD_CLIENT_SECRET: "x", DISCORD_BOT_TOKEN: "x",
    DISCORD_REDIRECT_URI: `${url}/auth/discord/callback`, KAFCORD_OWNER_DISCORD_ID: ownerId,
  },
  stdio: "ignore",
});

let browser;
try {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { if ((await fetch(`${url}/api/health`)).ok) break; } catch { /* still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${microphone}`, "--autoplay-policy=no-user-gesture-required"];
  for (const channel of ["msedge", "chrome", undefined]) {
    try { browser = await chromium.launch({ headless: true, args, ...(channel ? { channel } : {}) }); break; } catch { /* next browser */ }
  }
  if (!browser) throw new Error("No Edge, Chrome or Chromium available.");
  const context = await browser.newContext({ permissions: ["microphone"] });
  const signature = createHmac("sha256", secret).update("ana-session").digest("base64url");
  await context.addCookies([{ name: "kafcord_session", value: `ana-session.${signature}`, url }]);
  // The voice filter and the browser's own suppression would remove a steady tone.
  await context.addInitScript(() => {
    localStorage.setItem("kafcord:voice-filter", "false");
    localStorage.setItem("kafcord:noise-suppression", "false");
    localStorage.setItem("kafcord:echo-cancellation", "false");
  });
  const page = await context.newPage();
  await page.goto(url);
  const terms = page.getByRole("dialog", { name: "Termos de uso e privacidade" });
  await terms.getByRole("checkbox").check();
  await terms.getByRole("button", { name: "Aceitar e continuar" }).click();
  await terms.waitFor({ state: "detached" });

  const join_ = async () => {
    const leave = page.getByRole("button", { name: "Desconectar da chamada" });
    await page.getByRole("button", { name: /Café aberto/ }).first().click();
    await leave.waitFor({ timeout: 10_000 });
    await page.getByText(/Gravando amostra de voz/).waitFor({ timeout: 10_000 });
  };
  const entry = async () => (await (await context.request.get(`${url}/api/admin/voice-samples`)).json()).samples[0];
  const waitForEntry = async (what, seconds, accept) => {
    let last;
    for (let i = 0; i < seconds; i += 1) {
      last = await entry();
      if (accept(last)) { console.log(`  ok   ${what} (${last.file ? `${last.file}, ${last.seconds} s` : `${last.progressSeconds} s`})`); return last; }
      await page.waitForTimeout(1000);
    }
    throw new Error(`${what}: ${JSON.stringify(last)}`);
  };

  await join_();
  const before = await waitForEntry("progress grows while the gate stays open", 25, (sample) => sample.progressSeconds >= 10);
  await page.reload();
  await page.locator(".app-shell").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  const after = await entry();
  if (after.progressSeconds < before.progressSeconds) throw new Error(`the reload lost speech: ${before.progressSeconds} s -> ${after.progressSeconds} s`);
  console.log(`  ok   a reload keeps what was collected (${after.progressSeconds} s)`);
  if (!await page.getByRole("button", { name: "Desconectar da chamada" }).count()) await join_();
  await waitForEntry("the sample reaches the server", 80, (sample) => Boolean(sample.file));
} catch (error) {
  console.error(`  FAIL ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => undefined);
  server.kill();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(work, { recursive: true, force: true });
}
