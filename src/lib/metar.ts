import type { MetarReport } from "../../shared/metar";

export type MetarResult = { report: MetarReport } | { error: string };

const KEEP_MS = 5 * 60_000;
const requests = new Map<string, { startedAt: number; result: Promise<MetarResult> }>();
const UNAVAILABLE = "Não foi possível consultar o METAR.";

/** The latest report of an airport; cards of the same airport share one request for a few minutes. */
export function requestMetar(icao: string) {
  const current = requests.get(icao);
  if (current && Date.now() - current.startedAt < KEEP_MS) return current.result;
  const result: Promise<MetarResult> = fetch(`/api/metar/${encodeURIComponent(icao)}`, { credentials: "same-origin" })
    .then(async (response) => {
      const body = await response.json() as MetarReport & { error?: string };
      return response.ok ? { report: body } : { error: body.error ?? UNAVAILABLE };
    })
    .catch(() => ({ error: UNAVAILABLE }));
  requests.set(icao, { startedAt: Date.now(), result });
  // A failure is asked again the next time it is shown.
  void result.then((outcome) => { if ("error" in outcome && requests.get(icao)?.result === result) requests.delete(icao); });
  return result;
}

const COVERS: Record<string, string> = { FEW: "Poucas nuvens", SCT: "Nuvens esparsas", BKN: "Nublado", OVC: "Encoberto", OVX: "Céu obscurecido" };

export function windText({ windDirection, windSpeedKt, windGustKt }: MetarReport) {
  if (windSpeedKt === null) return "Não informado";
  if (windSpeedKt === 0) return "Calmo";
  const direction = windDirection === "VRB" ? "Variável" : windDirection === null ? "" : `${String(windDirection).padStart(3, "0")}°`;
  return `${direction} ${windSpeedKt} kt${windGustKt === null ? "" : `, rajadas de ${windGustKt} kt`}`.trim();
}

const kilometres = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 1 });

/** Visibility in metric units, read from the report itself when it is written in metres. */
export function visibilityText({ raw, visibilityMiles }: MetarReport) {
  const observation = raw.split(/\s(?:RMK|TEMPO|BECMG)\b/)[0];
  if (/\sCAVOK\b/.test(observation)) return "10 km ou mais (CAVOK)";
  const metres = /\s(\d{4})(?:NDV)?(?=\s|$)/.exec(observation)?.[1];
  if (metres) {
    if (metres === "9999") return "10 km ou mais";
    return Number(metres) < 1000 ? `${Number(metres)} m` : `${kilometres(Number(metres) / 1000)} km`;
  }
  if (!visibilityMiles) return "Não informada";
  const miles = Number.parseFloat(visibilityMiles);
  if (!Number.isFinite(miles)) return "Não informada";
  if (visibilityMiles.endsWith("+") && miles >= 6) return "10 km ou mais";
  return `${kilometres(miles * 1.609344)} km`;
}

export function cloudsText({ raw, clouds }: MetarReport) {
  const layers = clouds.filter((layer) => COVERS[layer.cover]);
  if (layers.length === 0) return /\s(CAVOK|SKC|CLR|NSC|NCD)\b/.test(raw) ? "Sem nuvens significativas" : "Não informadas";
  return layers.map((layer) => `${COVERS[layer.cover]}${layer.baseFt === null ? "" : ` a ${layer.baseFt.toLocaleString("pt-BR")} ft`}`).join(" · ");
}

export function observedText(observedAt: string | null) {
  if (!observedAt) return "Horário não informado";
  const time = new Date(observedAt).toLocaleString("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `Observado em ${time} UTC`;
}
