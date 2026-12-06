// Isolated server check for the discontinued-service mode (KAFCORD_SHUTDOWN=1): the server
// refuses accounts, API, files and real-time connections, keeps the health check and the
// client reachable, and goes back to normal when the flag is removed (reversible).
import { createHmac } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { io } from "socket.io-client";

const repo = process.cwd();
const work = mkdtempSync(join(tmpdir(), "kcord-shutdown-"));
mkdirSync(join(work, "data"), { recursive: true });
mkdirSync(join(work, "dist"), { recursive: true });
writeFileSync(join(work, "dist", "index.html"), "<!doctype html><title>client</title>");

const secret = "shutdown-test-secret";
const sign = (id) => `${id}.${createHmac("sha256", secret).update(id).digest("base64url")}`;
writeFileSync(join(work, "data", "auth-sessions.json"), JSON.stringify([{
  id: "member-session", purpose: "login", kafcordUserId: "user-1", memberships: [], guilds: [],
  user: { id: "222222222222222222", username: "Amigo", global_name: "Amigo", avatar: null },
  expiresAt: Date.now() + 3_600_000,
}]));

const port = Number(process.env.KCORD_TEST_PORT ?? 3314);
const url = `http://127.0.0.1:${port}`;
let serverLog = "";
let server;

async function start(shutdown) {
  serverLog = "";
  server = spawn(process.execPath, [join(repo, "node_modules/tsx/dist/cli.mjs"), join(repo, "server/index.ts")], {
    cwd: work,
    env: {
      ...process.env, PORT: String(port), HOST: "127.0.0.1", SESSION_SECRET: secret, DISCORD_CLIENT_ID: "x", DISCORD_CLIENT_SECRET: "x",
      DISCORD_BOT_TOKEN: "x", DISCORD_REDIRECT_URI: `${url}/auth/discord/callback`,
      KAFCORD_SHUTDOWN: shutdown ? "1" : "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => { serverLog += d; });
  server.stderr.on("data", (d) => { serverLog += d; });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${url}/api/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("servidor não iniciou");
}

const stop = () => new Promise((resolve) => {
  if (!server || server.exitCode !== null) return resolve();
  server.once("exit", resolve);
  server.kill();
});

const connect = () => new Promise((resolve) => {
  const socket = io(url, { transports: ["websocket"], forceNew: true, reconnection: false, extraHeaders: { cookie: `kafcord_session=${sign("member-session")}` } });
  const timer = setTimeout(() => { socket.disconnect(); resolve({ outcome: "timeout" }); }, 5000);
  socket.on("connect", () => { clearTimeout(timer); resolve({ outcome: "connected", socket }); });
  socket.on("connect_error", (error) => { clearTimeout(timer); socket.disconnect(); resolve({ outcome: "refused", message: error.message }); });
});

try {
  await start(true);

  const health = await (await fetch(`${url}/api/health`)).json();
  assert.equal(health.discontinued, true);
  console.log("OK /api/health informa que o serviço foi encerrado.");

  for (const path of ["/api/auth/me", "/api/rtc-config", "/files/x.png", "/avatars/x.png", "/download", "/downloads/latest.yml", "/auth/discord/login"]) {
    const response = await fetch(`${url}${path}`, { redirect: "manual", headers: { cookie: `kafcord_session=${sign("member-session")}` } });
    assert.equal(response.status, 410, `${path} respondeu ${response.status}`);
    assert.equal((await response.json()).error, "service_discontinued");
  }
  console.log("OK conta, API, arquivos e downloads respondem 410.");

  const page = await fetch(`${url}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>client<\/title>/);
  console.log("OK o cliente continua sendo servido para mostrar a despedida.");

  const refused = await connect();
  assert.equal(refused.outcome, "refused", `socket: ${refused.outcome}`);
  assert.equal(refused.message, "service_discontinued");
  console.log("OK conexão em tempo real, mesmo com sessão válida, é recusada.");

  // Reversible: the same data, without the flag, is a normal server again.
  await stop();
  await start(false);
  assert.equal((await (await fetch(`${url}/api/health`)).json()).discontinued, false);
  assert.notEqual((await fetch(`${url}/api/auth/me`)).status, 410);
  const reopened = await connect();
  assert.equal(reopened.outcome, "connected", `socket após remover a flag: ${reopened.outcome}`);
  reopened.socket.disconnect();
  console.log("OK sem a flag o servidor volta ao normal (reversível).");

  console.log("Smoke test aprovado: serviço encerrado recusa tudo e volta ao normal ao remover KAFCORD_SHUTDOWN.");
} catch (error) {
  console.error("FALHOU:", error.message, "\n", serverLog.slice(-1500));
  process.exitCode = 1;
} finally {
  await stop();
  rmSync(work, { recursive: true, force: true });
}
