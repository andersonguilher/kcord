import express from "express";
import { ICAO_PATTERN, type MetarReport } from "../shared/metar.ts";

// Public weather service of the US National Weather Service: no key, at most 100
// requests a minute, and most airports report once an hour.
const METAR_URL = "https://aviationweather.gov/api/data/metar";
const USER_AGENT = "metar-client/1.0";
const CACHE_MS = 5 * 60_000;
// When the service fails, a report this recent is still better than an error.
const STALE_MS = 3 * 60 * 60_000;
const MAX_CACHED = 500;
// The service often stalls or answers 502 for a moment, then answers at once:
// a short timeout and a couple of new attempts beat one long wait.
const ATTEMPT_TIMEOUT_MS = 5_000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 400;
const MAX_RESPONSE_CHARS = 64 * 1024;
const REQUESTS_PER_USER_PER_MINUTE = 20;
const UPSTREAM_PER_MINUTE = 60;
const FLIGHT_CATEGORIES = new Set(["VFR", "MVFR", "IFR", "LIFR"]);

const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** Keeps only the expected fields of the service's answer, or null when it has no report. */
export function parseMetar(icao: string, body: unknown): MetarReport | null {
  const entry = (Array.isArray(body) ? body[0] : null) as Record<string, unknown> | null | undefined;
  const raw = text(entry?.rawOb, 600);
  if (!entry || !raw) return null;
  const observed = number(entry.obsTime);
  const visibility = typeof entry.visib === "number" ? String(entry.visib) : text(entry.visib, 8);
  const category = text(entry.fltCat, 4);
  return {
    icao,
    name: text(entry.name, 100),
    raw,
    observedAt: observed !== null && observed > 0 && observed < 1e11 ? new Date(observed * 1000).toISOString() : null,
    temperatureC: number(entry.temp),
    dewPointC: number(entry.dewp),
    windDirection: entry.wdir === "VRB" ? "VRB" : number(entry.wdir),
    windSpeedKt: number(entry.wspd),
    windGustKt: number(entry.wgst),
    visibilityMiles: visibility,
    pressureHpa: number(entry.altim),
    clouds: (Array.isArray(entry.clouds) ? entry.clouds : []).slice(0, 6).flatMap((layer: { cover?: unknown; base?: unknown } | null) => {
      const cover = text(layer?.cover, 8);
      return cover ? [{ cover, baseFt: number(layer?.base) }] : [];
    }),
    flightCategory: category && FLIGHT_CATEGORIES.has(category) ? category as MetarReport["flightCategory"] : null,
  };
}

/** Counts calls per key inside a one minute window. */
function minuteLimiter(limit: number, now: () => number) {
  const windows = new Map<string, { start: number; count: number }>();
  return (key: string) => {
    const entry = windows.get(key);
    if (!entry || now() - entry.start > 60_000) {
      if (windows.size > 5000) windows.clear();
      windows.set(key, { start: now(), count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

export function createMetarRouter(
  identify: (request: express.Request) => string | null,
  {
    fetchMetar = fetch,
    now = Date.now,
    retryDelayMs = RETRY_DELAY_MS,
  }: { fetchMetar?: typeof fetch; now?: () => number; retryDelayMs?: number } = {},
) {
  const router = express.Router();
  const cache = new Map<string, { report: MetarReport | null; expiresAt: number }>();
  const pending = new Map<string, Promise<MetarReport | null>>();
  const allowUser = minuteLimiter(REQUESTS_PER_USER_PER_MINUTE, now);
  const allowUpstream = minuteLimiter(UPSTREAM_PER_MINUTE, now);

  async function attempt(icao: string) {
    const response = await fetchMetar(`${METAR_URL}?ids=${icao}&format=json`, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
    });
    // 204: a valid question with no report.
    if (response.status === 204) return null;
    if (!response.ok) {
      // A 4xx will answer the same next time; 429 and 5xx are passing.
      const passing = response.status === 429 || response.status >= 500;
      throw Object.assign(new Error(`METAR service answered ${response.status}`), { passing });
    }
    const body = await response.text();
    if (body.length > MAX_RESPONSE_CHARS) throw new Error("METAR answer too large");
    return parseMetar(icao, JSON.parse(body));
  }

  /** Asks again after a timeout, a network error or a passing status, within the upstream limit. */
  async function download(icao: string) {
    for (let tries = 1; ; tries += 1) {
      try {
        return await attempt(icao);
      } catch (error) {
        const passing = (error as { passing?: boolean }).passing
          ?? (error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError"));
        if (!passing || tries >= MAX_ATTEMPTS || !allowUpstream("all")) throw error;
        if (retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs * tries));
      }
    }
  }

  function load(icao: string) {
    let request = pending.get(icao);
    if (!request) {
      request = download(icao).then((report) => {
        cache.delete(icao);
        cache.set(icao, { report, expiresAt: now() + CACHE_MS });
        while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
        return report;
      }).finally(() => pending.delete(icao));
      pending.set(icao, request);
    }
    return request;
  }

  router.get("/api/metar/:icao", async (request, response) => {
    const userId = identify(request);
    if (!userId) {
      response.status(401).json({ error: "Entre com sua conta Discord para consultar o METAR." });
      return;
    }
    const icao = String(request.params.icao).toUpperCase();
    if (!ICAO_PATTERN.test(icao)) {
      response.status(400).json({ error: "Use o código ICAO do aeroporto, como SBGR." });
      return;
    }
    if (!allowUser(userId)) {
      response.status(429).json({ error: "Muitas consultas de METAR. Aguarde um instante." });
      return;
    }
    const cached = cache.get(icao);
    let report: MetarReport | null;
    if (cached && cached.expiresAt > now()) {
      report = cached.report;
    } else {
      if (!pending.has(icao) && !allowUpstream("all")) {
        response.status(503).json({ error: "Muitas consultas de METAR. Aguarde um instante." });
        return;
      }
      try {
        report = await load(icao);
      } catch (error) {
        console.warn(`METAR ${icao} failed: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
        // An older report of the same airport, which carries its own observation time.
        if (cached?.report && now() - (cached.expiresAt - CACHE_MS) < STALE_MS) {
          report = cached.report;
        } else {
          response.status(502).json({ error: "O serviço de METAR não respondeu. Tente de novo em instantes." });
          return;
        }
      }
    }
    if (!report) {
      response.status(404).json({ error: `Sem boletim METAR para ${icao}.` });
      return;
    }
    response.setHeader("Cache-Control", "private, max-age=60");
    response.json(report);
  });

  return router;
}
