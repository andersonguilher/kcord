import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMetarRouter, parseMetar } from "../server/metar.ts";
import { metarCommand, type MetarReport } from "../shared/metar.ts";
import { cloudsText, observedText, visibilityText, windText } from "../src/lib/metar.ts";

const raw = "METAR SBGR 010200Z 09007KT 9999 OVC009 20/19 Q1021";
const answer = [{ icaoId: "SBGR", obsTime: 1796090400, temp: 20, dewp: 19, wdir: 90, wspd: 7, visib: "6+", altim: 1021, rawOb: raw, name: "Sao Paulo Intl", clouds: [{ cover: "OVC", base: 900 }], fltCat: "IFR", extra: "ignored" }];
const report = parseMetar("SBGR", answer) as MetarReport;

describe("the /metar command", () => {
  it("takes one airport code, in any case", () => {
    expect(metarCommand("/metar SBGR")).toBe("SBGR");
    expect(metarCommand("  /METAR sbsp  ")).toBe("SBSP");
    expect(metarCommand("/metar K1V4")).toBe("K1V4");
  });

  it("ignores everything else", () => {
    for (const text of ["metar SBGR", "/metar", "/metar SBG", "/metar SBGRX", "/metar 1BGR", "/metar SBGR agora", "veja /metar SBGR", "/metar ../x"]) {
      expect(metarCommand(text)).toBeNull();
    }
  });
});

describe("reading the service's answer", () => {
  it("keeps the expected fields", () => {
    expect(report).toEqual({
      icao: "SBGR",
      name: "Sao Paulo Intl",
      raw,
      observedAt: new Date(1796090400 * 1000).toISOString(),
      temperatureC: 20,
      dewPointC: 19,
      windDirection: 90,
      windSpeedKt: 7,
      windGustKt: null,
      visibilityMiles: "6+",
      pressureHpa: 1021,
      clouds: [{ cover: "OVC", baseFt: 900 }],
      flightCategory: "IFR",
    });
  });

  it("has no report without the report text, and drops values of the wrong type", () => {
    expect(parseMetar("SBGR", [])).toBeNull();
    expect(parseMetar("SBGR", { error: "x" })).toBeNull();
    expect(parseMetar("SBGR", [null])).toBeNull();
    expect(parseMetar("SBGR", [{ rawOb: raw, temp: "quente", clouds: "muitas", fltCat: "ALTA", obsTime: 1e20 }]))
      .toMatchObject({ temperatureC: null, clouds: [], flightCategory: null, observedAt: null });
  });
});

describe("showing a report", () => {
  it("describes wind, clouds and time", () => {
    expect(windText(report)).toBe("090° 7 kt");
    expect(windText({ ...report, windDirection: "VRB", windSpeedKt: 3 })).toBe("Variável 3 kt");
    expect(windText({ ...report, windSpeedKt: 0 })).toBe("Calmo");
    expect(windText({ ...report, windGustKt: 22 })).toBe("090° 7 kt, rajadas de 22 kt");
    expect(cloudsText(report)).toBe("Encoberto a 900 ft");
    expect(cloudsText({ ...report, clouds: [], raw: "METAR SBGR 010200Z 09007KT CAVOK 20/10 Q1021" })).toBe("Sem nuvens significativas");
    expect(observedText(report.observedAt)).toContain("UTC");
  });

  it("shows visibility in metric units", () => {
    expect(visibilityText(report)).toBe("10 km ou mais");
    expect(visibilityText({ ...report, raw: "METAR SBGR 010200Z 09007KT 0800 FG Q1021" })).toBe("800 m");
    expect(visibilityText({ ...report, raw: "METAR SBGR 010200Z 09007KT 4500 BR Q1021" })).toBe("4,5 km");
    expect(visibilityText({ ...report, raw: "METAR SBGR 010200Z 09007KT CAVOK Q1021" })).toBe("10 km ou mais (CAVOK)");
    // American reports give miles; remarks must not be read as metres.
    expect(visibilityText({ ...report, raw: "METAR KJFK 010151Z 31019KT 10SM FEW047 A3001 RMK 1234", visibilityMiles: "10+" })).toBe("10 km ou mais");
    expect(visibilityText({ ...report, raw: "METAR KJFK 010151Z 31019KT 2SM BR A3001", visibilityMiles: "2" })).toBe("3,2 km");
    expect(visibilityText({ ...report, raw: "METAR KJFK 010151Z", visibilityMiles: null })).toBe("Não informada");
  });
});

describe("metar route", () => {
  let server: Server;
  let base: string;
  let user: string | null;
  let time: number;
  let fetchMetar: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    user = "u1";
    time = 1_000_000;
    fetchMetar = vi.fn(() => Promise.resolve(new Response(JSON.stringify(answer))));
    const app = express();
    app.use(createMetarRouter(() => user, { fetchMetar: fetchMetar as unknown as typeof fetch, now: () => time, retryDelayMs: 0 }));
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not start");
    base = `http://127.0.0.1:${address.port}/api/metar`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("answers a signed-in member and asks the service once for a few minutes", async () => {
    const first = await fetch(`${base}/sbgr`);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(report);
    expect((await fetch(`${base}/SBGR`)).status).toBe(200);
    expect(fetchMetar).toHaveBeenCalledTimes(1);
    expect(fetchMetar.mock.calls[0][0]).toBe("https://aviationweather.gov/api/data/metar?ids=SBGR&format=json");
    time += 5 * 60_000 + 1;
    await fetch(`${base}/SBGR`);
    expect(fetchMetar).toHaveBeenCalledTimes(2);
  });

  it("refuses visitors and anything that is not an airport code without calling the service", async () => {
    expect((await fetch(`${base}/SB%26R`)).status).toBe(400);
    expect((await fetch(`${base}/SBGRSBSP`)).status).toBe(400);
    user = null;
    expect((await fetch(`${base}/SBGR`)).status).toBe(401);
    expect(fetchMetar).not.toHaveBeenCalled();
  });

  it("says when an airport has no report, and remembers it", async () => {
    fetchMetar.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));
    expect((await fetch(`${base}/ZZZZ`)).status).toBe(404);
    expect((await fetch(`${base}/ZZZZ`)).status).toBe(404);
    expect(fetchMetar).toHaveBeenCalledTimes(1);
  });

  it("asks again when the service stalls or fails for a moment", async () => {
    const timeout = () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    fetchMetar.mockImplementationOnce(timeout);
    fetchMetar.mockImplementationOnce(() => Promise.resolve(new Response("busy", { status: 502 })));
    const answered = await fetch(`${base}/SBGR`);
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual(report);
    expect(fetchMetar).toHaveBeenCalledTimes(3);
  });

  it("does not ask again when the answer will not change", async () => {
    fetchMetar.mockImplementation(() => Promise.resolve(new Response("bad", { status: 400 })));
    expect((await fetch(`${base}/SBGR`)).status).toBe(502);
    expect(fetchMetar).toHaveBeenCalledTimes(1);
    fetchMetar.mockImplementation(() => Promise.resolve(new Response("not json")));
    expect((await fetch(`${base}/SBSP`)).status).toBe(502);
    expect(fetchMetar).toHaveBeenCalledTimes(2);
  });

  it("reports a failing service after three tries and tries again next time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMetar.mockImplementation(() => Promise.reject(new TypeError("fetch failed")));
    expect((await fetch(`${base}/SBGR`)).status).toBe(502);
    expect(fetchMetar).toHaveBeenCalledTimes(3);
    fetchMetar.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(answer))));
    expect((await fetch(`${base}/SBGR`)).status).toBe(200);
  });

  it("shows the last report of a few hours when the service fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await fetch(`${base}/SBGR`)).status).toBe(200);
    fetchMetar.mockImplementation(() => Promise.reject(new TypeError("fetch failed")));
    time += 2 * 60 * 60_000;
    const stale = await fetch(`${base}/SBGR`);
    expect(stale.status).toBe(200);
    expect(await stale.json()).toEqual(report);
    time += 2 * 60 * 60_000;
    expect((await fetch(`${base}/SBGR`)).status).toBe(502);
  });

  it("limits how often one member asks", async () => {
    for (let index = 0; index < 20; index += 1) expect((await fetch(`${base}/SBGR`)).status).toBe(200);
    expect((await fetch(`${base}/SBGR`)).status).toBe(429);
    user = "u2";
    expect((await fetch(`${base}/SBGR`)).status).toBe(200);
  });

  it("stays under the service's limit however many members ask", async () => {
    for (let index = 0; index < 60; index += 1) {
      user = `u${index}`;
      await fetch(`${base}/A${String(index).padStart(3, "0")}`);
    }
    user = "last";
    expect((await fetch(`${base}/SBGR`)).status).toBe(503);
    expect(fetchMetar).toHaveBeenCalledTimes(60);
  });
});
