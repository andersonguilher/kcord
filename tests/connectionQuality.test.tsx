// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionBadge, connectionText } from "../src/components/connectionBadge.tsx";
import { SAMPLE_EVERY_MS, useConnectionQuality } from "../src/hooks/useConnectionQuality.ts";
import { DISCONNECTED, levelOf, ownQuality, qualityFrom, readSample, type ConnectionQuality, type StatsSample } from "../src/lib/connectionQuality.ts";

const report = ({ ping = 0.043, received = 0, lost = 0, fraction = 0 } = {}) => new Map<string, object>([
  ["T", { id: "T", type: "transport", selectedCandidatePairId: "P2" }],
  ["P1", { id: "P1", type: "candidate-pair", state: "succeeded", nominated: true, currentRoundTripTime: 9 }],
  ["P2", { id: "P2", type: "candidate-pair", currentRoundTripTime: ping }],
  ["I", { id: "I", type: "inbound-rtp", kind: "audio", packetsReceived: received, packetsLost: lost }],
  ["R", { id: "R", type: "remote-inbound-rtp", kind: "audio", fractionLost: fraction, roundTripTime: 7 }],
  // A screen that is no longer sent keeps an old value; only the voice counts.
  ["V", { id: "V", type: "remote-inbound-rtp", kind: "video", fractionLost: 0.9 }],
]);
const sample = (values: Partial<StatsSample> = {}): StatsSample => ({ pingMs: 40, incoming: {}, outgoingLoss: null, ...values });
const incoming = (received: number, lost: number) => ({ incoming: { I: { received, lost } } });
const quality = (values: Partial<ConnectionQuality> = {}): ConnectionQuality => ({ level: "good", pingMs: 40, lossPercent: 0, ...values });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("reading statistics", () => {
  it("takes the ping of the pair in use and the loss of the voice", () => {
    expect(readSample(report({ received: 100, lost: 3, fraction: 0.01 }))).toEqual({ pingMs: 43, incoming: { I: { received: 100, lost: 3 } }, outgoingLoss: 0.01 });
  });

  it("falls back when the browser names no pair in use", () => {
    const stats = report();
    stats.delete("T");
    expect(readSample(stats).pingMs).toBe(9000);
    stats.delete("P1");
    expect(readSample(stats).pingMs).toBe(7000);
    expect(readSample(new Map())).toEqual({ pingMs: null, incoming: {}, outgoingLoss: null });
  });

  it("measures loss over the recent packets only", () => {
    // The 50 packets lost long ago do not count.
    expect(qualityFrom([sample(incoming(1000, 50)), sample(incoming(1190, 60))])?.lossPercent).toBe(5);
    expect(qualityFrom([sample(incoming(1000, 50)), sample(incoming(1400, 50))])?.lossPercent).toBe(0);
  });

  it("says nothing about loss with too little traffic, and survives counters that go back", () => {
    expect(qualityFrom([sample(incoming(10, 0)), sample(incoming(15, 5))])?.lossPercent).toBeNull();
    expect(qualityFrom([sample(incoming(100, 5)), sample(incoming(200, 3))])?.lossPercent).toBe(0);
    expect(qualityFrom([sample({ incoming: { old: { received: 5, lost: 5 } } }), sample(incoming(500, 100))])?.lossPercent).toBeNull();
  });

  it("uses the worse direction and the middle ping", () => {
    const samples = [sample({ pingMs: 41, outgoingLoss: 0.08, ...incoming(0, 0) }), sample({ pingMs: 900 }), sample({ pingMs: 52, outgoingLoss: 0.04, ...incoming(100, 1) })];
    expect(qualityFrom(samples)).toEqual({ level: "poor", pingMs: 50, lossPercent: 6 });
  });

  it("has no quality without any measurement", () => {
    expect(qualityFrom([])).toBeNull();
    expect(qualityFrom([sample({ pingMs: null })])).toBeNull();
  });

  it("grades ping and loss", () => {
    expect(levelOf(150, 1)).toBe("good");
    expect(levelOf(160, 0)).toBe("fair");
    expect(levelOf(20, 2)).toBe("fair");
    expect(levelOf(301, 0)).toBe("poor");
    expect(levelOf(null, 6)).toBe("poor");
  });

  it("judges this member by the middle of everyone, not by the worst", () => {
    const bad = quality({ level: "poor", pingMs: 600, lossPercent: 20 });
    expect(ownQuality([quality(), quality({ pingMs: 60 }), bad])).toEqual({ level: "good", pingMs: 60, lossPercent: 0 });
    expect(ownQuality([DISCONNECTED, DISCONNECTED])).toEqual(DISCONNECTED);
    expect(ownQuality([])).toBeNull();
  });
});

describe("the badge", () => {
  it("shows the ping, and the loss only when it is worth noticing", () => {
    expect(connectionText(quality({ lossPercent: 1 }))).toBe("40 ms");
    expect(connectionText(quality({ lossPercent: 4 }))).toBe("40 ms · perda 4%");
    expect(connectionText(quality({ level: "poor", pingMs: null, lossPercent: null }))).toBe("ruim");
    expect(connectionText(DISCONNECTED)).toBe("sem conexão");
  });

  it("describes whose connection it is", () => {
    render(<ConnectionBadge quality={quality({ level: "fair", lossPercent: 3 })} whose="com Ana" />);
    const badge = screen.getByRole("img", { name: "Conexão instável · ping 40 ms · perda de pacotes 3% (com Ana)" });
    expect(badge.querySelectorAll("rect.on")).toHaveLength(2);
  });
});

describe("watching the connections of a voice room", () => {
  type FakePeer = { connectionState: string; getStats: ReturnType<typeof vi.fn> };
  const peer = (connectionState = "connected", ping = 0.04): FakePeer => ({ connectionState, getStats: vi.fn(() => Promise.resolve(report({ ping }))) });
  let peers: Map<string, FakePeer>;

  beforeEach(() => {
    vi.useFakeTimers();
    peers = new Map();
  });

  const mount = (active = true) => {
    const peersRef = { current: peers as unknown as Map<string, RTCPeerConnection> };
    return renderHook((props: { active: boolean }) => useConnectionQuality({ peersRef, localPeerId: () => "me", ...props }), { initialProps: { active } });
  };
  const wait = (ms = SAMPLE_EVERY_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("reports each member and this one, and follows changes", async () => {
    peers.set("a", peer("connected", 0.04)).set("b", peer("connected", 0.2)).set("c", peer("connecting"));
    const { result } = mount();
    await wait(0);
    expect(Object.keys(result.current).sort()).toEqual(["a", "b", "me"]);
    expect(result.current.a).toMatchObject({ level: "good", pingMs: 40 });
    expect(result.current.b.level).toBe("fair");
    expect(result.current.me.pingMs).toBe(120);
    (peers.get("b") as FakePeer).connectionState = "disconnected";
    await wait();
    expect(result.current.b).toEqual(DISCONNECTED);
  });

  it("keeps the same answer while nothing changes", async () => {
    peers.set("a", peer());
    const { result } = mount();
    await wait(0);
    const first = result.current;
    await wait();
    expect(result.current).toBe(first);
  });

  it("measures nothing outside a room, and forgets on leaving", async () => {
    peers.set("a", peer());
    const view = mount(false);
    await wait();
    expect((peers.get("a") as FakePeer).getStats).not.toHaveBeenCalled();
    view.rerender({ active: true });
    await wait(0);
    expect(view.result.current.a).toBeTruthy();
    view.rerender({ active: false });
    expect(view.result.current).toEqual({});
  });

  it("skips a connection whose statistics cannot be read", async () => {
    peers.set("a", { connectionState: "connected", getStats: vi.fn(() => Promise.reject(new Error("closed"))) });
    const { result } = mount();
    await wait(0);
    expect(result.current).toEqual({});
  });
});
