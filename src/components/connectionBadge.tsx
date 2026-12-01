import type { ConnectionQuality } from "../lib/connectionQuality";

const NAMES = { good: "boa", fair: "instável", poor: "ruim" };
const HIGHLIGHT_LOSS = 2;

/** The short text beside the bars: the ping where it is measured, and any loss worth noticing. */
export function connectionText({ level, pingMs, lossPercent, disconnected }: ConnectionQuality) {
  if (disconnected) return "sem conexão";
  const main = pingMs === null ? NAMES[level] : `${pingMs} ms`;
  return lossPercent !== null && lossPercent >= HIGHLIGHT_LOSS ? `${main} · perda ${lossPercent}%` : main;
}

function connectionDetail(quality: ConnectionQuality) {
  if (quality.disconnected) return "Sem conexão no momento";
  return [
    `Conexão ${NAMES[quality.level]}`,
    quality.pingMs === null ? "" : `ping ${quality.pingMs} ms`,
    quality.lossPercent === null ? "" : `perda de pacotes ${quality.lossPercent}%`,
  ].filter(Boolean).join(" · ");
}

/** Signal bars and ping of one connection. `whose` completes the description, such as "de Ana". */
export function ConnectionBadge({ quality, whose }: { quality: ConnectionQuality; whose: string }) {
  const bars = quality.disconnected ? 0 : quality.level === "good" ? 3 : quality.level === "fair" ? 2 : 1;
  const detail = `${connectionDetail(quality)} (${whose})`;
  return (
    <div className={`connection-badge ${quality.level}`} role="img" aria-label={detail} title={detail}>
      <svg viewBox="0 0 14 12" aria-hidden="true">
        {[4, 8, 12].map((height, index) => <rect key={height} className={index < bars ? "on" : ""} x={index * 5} y={12 - height} width="3.5" height={height} rx="1" />)}
      </svg>
      {connectionText(quality)}
    </div>
  );
}
