// The "/metar SBGR" command and the weather report it shows, shared so the
// client and the server agree on what an airport code is.

export const ICAO_PATTERN = /^[A-Z][A-Z0-9]{3}$/;

/** The airport asked for by a message that is exactly "/metar XXXX", or null. */
export function metarCommand(text: string) {
  const icao = /^\s*\/metar\s+([a-z0-9]{4})\s*$/i.exec(text)?.[1].toUpperCase();
  return icao && ICAO_PATTERN.test(icao) ? icao : null;
}

export type MetarClouds = { cover: string; baseFt: number | null };

export type MetarReport = {
  icao: string;
  name: string | null;
  /** The report as issued. */
  raw: string;
  observedAt: string | null;
  temperatureC: number | null;
  dewPointC: number | null;
  /** Degrees, or "VRB" when the wind has no steady direction. */
  windDirection: number | "VRB" | null;
  windSpeedKt: number | null;
  windGustKt: number | null;
  /** Statute miles as the service gives it, such as "6+" or "2.5". */
  visibilityMiles: string | null;
  pressureHpa: number | null;
  clouds: MetarClouds[];
  flightCategory: "VFR" | "MVFR" | "IFR" | "LIFR" | null;
};
