import { type ReactNode, useEffect, useState } from "react";

// The service was discontinued. The server reports it on /api/health (KAFCORD_SHUTDOWN=1);
// in development, ?shutdown=preview shows this screen without touching the server.
function isPreview() {
  return import.meta.env.DEV && new URLSearchParams(window.location.search).get("shutdown") === "preview";
}

export function ServiceShutdownScreen() {
  return (
    <main className="shutdown-screen" aria-labelledby="shutdown-title">
      <article className="shutdown-card">
        <img className="shutdown-logo" src="/favicon.png" alt="" width={64} height={64} />
        <h1 id="shutdown-title">Kafcord encerra suas atividades</h1>
        <p>Chegou a hora de dizer adeus. O Kafcord foi encerrado e o serviço não está mais disponível.</p>
        <p>
          Criamos o Kafcord para ser um espaço de conversa, voz e compartilhamento de tela entre amigos e comunidades, com baixa
          latência e sem complicação. Cada servidor criado, cada call e cada tela compartilhada fizeram essa jornada valer a pena.
        </p>
        <h2>O que acontece agora</h2>
        <ul>
          <li>Os servidores, o chat, as chamadas de voz e o compartilhamento de tela foram desativados.</li>
          <li>Mensagens e arquivos enviados não ficarão mais acessíveis.</li>
          <li>Você já pode desinstalar o aplicativo com segurança. Ele não receberá mais atualizações.</li>
        </ul>
        <p>
          <strong>Obrigado de coração</strong> a todos que testaram, deram sugestões, reportaram problemas e usaram o Kafcord no
          dia a dia. Vocês fizeram parte da história do projeto.
        </p>
        <p className="shutdown-farewell">Até a próxima, e boas conversas, onde quer que elas aconteçam. 💜</p>
      </article>
    </main>
  );
}

type GateState = "checking" | "discontinued" | "open";

// Shows the farewell screen instead of the app once the server says it was discontinued.
// The app is only mounted after the check: against a discontinued server it would start
// requests that are refused and break. If the check fails (offline, server down) the app
// loads as usual.
export function ServiceShutdownGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>(() => (isPreview() ? "discontinued" : "checking"));

  useEffect(() => {
    if (state !== "checking") return;
    // A run cancelled by cleanup (StrictMode runs effects twice) must not decide anything;
    // only the timeout below may turn an aborted request into "open".
    let cancelled = false;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4000);
    fetch("/api/health", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((health: { discontinued?: unknown } | null) => {
        if (!cancelled) setState(health?.discontinued === true ? "discontinued" : "open");
      })
      .catch(() => {
        if (!cancelled) setState("open");
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [state]);

  if (state === "checking") return null;
  return state === "discontinued" ? <ServiceShutdownScreen /> : children;
}
