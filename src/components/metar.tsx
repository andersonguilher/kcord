import { useEffect, useState } from "react";
import { cloudsText, observedText, requestMetar, visibilityText, windText, type MetarResult } from "../lib/metar";

/** The airport's latest weather report. */
export function MetarCard({ icao }: { icao: string }) {
  const [result, setResult] = useState<MetarResult | null>(null);
  useEffect(() => {
    let active = true;
    setResult(null);
    void requestMetar(icao).then((outcome) => { if (active) setResult(outcome); });
    return () => { active = false; };
  }, [icao]);

  if (!result) return <div className="metar-card" role="status">Consultando o tempo em {icao}…</div>;
  if ("error" in result) return <div className="metar-card" role="status">{result.error}</div>;
  const { report } = result;
  const degrees = (value: number | null) => (value === null ? "—" : `${Math.round(value)} °C`);
  return (
    <section className="metar-card" aria-label={`METAR de ${report.icao}`}>
      <header>
        <b>{report.icao}</b>
        {report.name && <span>{report.name}</span>}
        {report.flightCategory && <em className={`metar-category ${report.flightCategory.toLowerCase()}`}>{report.flightCategory}</em>}
      </header>
      <dl>
        <div><dt>Vento</dt><dd>{windText(report)}</dd></div>
        <div><dt>Visibilidade</dt><dd>{visibilityText(report)}</dd></div>
        <div><dt>Nuvens</dt><dd>{cloudsText(report)}</dd></div>
        <div><dt>Temperatura</dt><dd>{degrees(report.temperatureC)} · orvalho {degrees(report.dewPointC)}</dd></div>
        <div><dt>QNH</dt><dd>{report.pressureHpa === null ? "—" : `${Math.round(report.pressureHpa)} hPa`}</dd></div>
      </dl>
      <code>{report.raw}</code>
      <small>{observedText(report.observedAt)} · boletim mais recente</small>
    </section>
  );
}
