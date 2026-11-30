// Runs the local client against a real KCord server, to try client changes with
// real accounts and data. No local server is started. `--desktop` also opens it
// in Electron. KCORD_REMOTE_SERVER overrides the server.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";

const remote = new URL(process.env.KCORD_REMOTE_SERVER || "https://kafcord.kafly.com.br").origin;
// The desktop shell only trusts this local port.
const port = 5173;
const localUrl = `http://localhost:${port}`;

// Discord always returns to the server's own domain, so the session cannot be
// created here directly. This page uses the app's confirmation-code login: sign in
// on the server in another window, then claim that session for localhost.
const loginPage = `<!doctype html>
<html lang="pt-BR">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Entrar no KCord local</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #111214; color: #dbdee1; font: 15px/1.5 system-ui, sans-serif; }
  main { width: min(90vw, 360px); text-align: center; }
  strong { display: block; margin: 16px 0; font-size: 2rem; letter-spacing: .2em; color: white; }
  button { padding: 12px 20px; border: 0; border-radius: 8px; background: #5865f2; color: white; font: inherit; font-weight: 700; cursor: pointer; }
  button:disabled { opacity: .5; }
  small { display: block; margin-top: 16px; color: #949ba4; }
</style>
<main>
  <h1>KCord local</h1>
  <p>Servidor: ${remote}</p>
  <strong id="code">······</strong>
  <button id="open" type="button" disabled>Entrar com Discord</button>
  <small id="status">Preparando o login…</small>
</main>
<script>
  const status = document.getElementById("status");
  const button = document.getElementById("open");
  const post = (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  (async () => {
    const response = await post("/api/auth/handoff", {});
    const handoff = await response.json();
    if (!response.ok) throw new Error(handoff.error || response.status);
    document.getElementById("code").textContent = handoff.code;
    status.textContent = "Na nova janela, leia o QR code com o app do Discord no celular (ou use e-mail e senha) e confirme se o código for igual.";
    button.disabled = false;
    // Discord hides its QR code login in narrow windows.
    button.onclick = () => window.open(${JSON.stringify(`${remote}/auth/discord/login?handoff=`)} + encodeURIComponent(handoff.id), "_blank", "width=1100,height=820");
    const claim = async () => {
      const result = await (await post("/api/auth/handoff/claim", { id: handoff.id })).json().catch(() => ({}));
      if (result.status === "done") return location.replace("/");
      if (result.status === "expired" || result.status === "forbidden") {
        status.textContent = "O pedido expirou. Recarregue a página.";
        button.disabled = true;
        return;
      }
      setTimeout(claim, 2000);
    };
    claim();
  })().catch((error) => { status.textContent = "Não foi possível iniciar o login: " + error.message; });
</script>
</html>`;

const remoteLogin = {
  name: "kcord-remote-login",
  configureServer(server) {
    server.middlewares.use("/auth/discord/login", (_request, response) => {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.end(loginPage);
    });
  },
};

const target = { target: remote, changeOrigin: true };
const server = await createServer({
  plugins: [remoteLogin],
  server: {
    port,
    strictPort: true,
    // Replaces the local server targets from vite.config.ts.
    proxy: { "/api": target, "/files": target, "/socket.io": { ...target, ws: true } },
  },
});
await server.listen();
console.log(`KCord local em ${localUrl}, conectado a ${remote}`);
console.log("Atenção: contas, mensagens e arquivos são os reais.");

if (process.argv.includes("--desktop")) {
  const { default: electronPath } = await import("electron");
  // A separate profile runs beside the installed app without sharing its login.
  const profile = join(process.env.APPDATA ?? homedir(), "KCord-dev-remote");
  const env = { ...process.env, KAFCORD_DESKTOP_URL: localUrl };
  // VS Code shells export it, which would start Electron as plain Node.
  delete env.ELECTRON_RUN_AS_NODE;
  const desktop = spawn(electronPath, [".", `--user-data-dir=${profile}`], { env, stdio: "inherit" });
  desktop.on("exit", async (code) => {
    await server.close();
    process.exit(code ?? 0);
  });
}
