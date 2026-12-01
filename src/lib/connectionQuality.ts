// How good the voice connection with each member is, from WebRTC statistics.

export type ConnectionLevel = "good" | "fair" | "poor";

export type ConnectionQuality = {
  level: ConnectionLevel;
  /** Round trip in milliseconds, or null when this call does not measure it. */
  pingMs: number | null;
  /** Packets lost recently, from 0 to 100, or null when there is too little traffic to tell. */
  lossPercent: number | null;
  /** The connection is down right now. */
  disconnected?: boolean;
};

export const DISCONNECTED: ConnectionQuality = { level: "poor", pingMs: null, lossPercent: null, disconnected: true };

/** One reading of a connection's statistics. */
export type StatsSample = {
  pingMs: number | null;
  /** Cumulative counts of each incoming stream, by report id. */
  incoming: Record<string, { received: number; lost: number }>;
  /** Share of what this side sends that the other side reports missing, from 0 to 1. */
  outgoingLoss: number | null;
};

/** Readings kept per connection, which covers about the last ten seconds. */
export const SAMPLES_KEPT = 4;
const MIN_PACKETS = 20;
const FAIR_PING_MS = 150;
const POOR_PING_MS = 300;
const FAIR_LOSS = 2;
const POOR_LOSS = 5;

const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

type Entry = Record<string, unknown> & { id: string; type: string };

export function readSample(report: { forEach: (callback: (entry: unknown) => void) => void }): StatsSample {
  const entries: Entry[] = [];
  report.forEach((entry) => entries.push(entry as Entry));

  const selected = entries.find((entry) => entry.type === "transport" && entry.selectedCandidatePairId)?.selectedCandidatePairId;
  const pair = entries.find((entry) => entry.id === selected)
    ?? entries.find((entry) => entry.type === "candidate-pair" && entry.state === "succeeded" && entry.nominated);
  // What the other side says about the audio sent to it; the voice is the stream that never stops.
  const remoteAudio = entries.filter((entry) => entry.type === "remote-inbound-rtp" && entry.kind === "audio");
  const roundTrip = finite(pair?.currentRoundTripTime) ?? remoteAudio.map((entry) => finite(entry.roundTripTime)).find((value) => value !== null) ?? null;
  const losses = remoteAudio.map((entry) => finite(entry.fractionLost)).filter((value): value is number => value !== null);

  return {
    pingMs: roundTrip === null ? null : roundTrip * 1000,
    incoming: Object.fromEntries(entries.filter((entry) => entry.type === "inbound-rtp").map((entry) => [entry.id, {
      received: finite(entry.packetsReceived) ?? 0,
      lost: finite(entry.packetsLost) ?? 0,
    }])),
    outgoingLoss: losses.length ? Math.max(...losses) : null,
  };
}

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Packets lost between the oldest and the newest reading, over every incoming stream present in both. */
function incomingLoss(samples: StatsSample[]) {
  const first = samples[0];
  const last = samples[samples.length - 1];
  let received = 0;
  let lost = 0;
  for (const [id, now] of Object.entries(last.incoming)) {
    const before = first.incoming[id];
    if (!before) continue;
    received += Math.max(0, now.received - before.received);
    lost += Math.max(0, now.lost - before.lost);
  }
  return received + lost >= MIN_PACKETS ? (lost / (received + lost)) * 100 : null;
}

export function levelOf(pingMs: number | null, lossPercent: number | null): ConnectionLevel {
  if ((pingMs ?? 0) > POOR_PING_MS || (lossPercent ?? 0) > POOR_LOSS) return "poor";
  if ((pingMs ?? 0) > FAIR_PING_MS || (lossPercent ?? 0) >= FAIR_LOSS) return "fair";
  return "good";
}

/** Rounded so that small changes do not redraw the call every few seconds. */
function describe(pingMs: number | null, lossPercent: number | null): ConnectionQuality | null {
  if (pingMs === null && lossPercent === null) return null;
  const ping = pingMs === null ? null : Math.max(1, Math.round(pingMs / 5) * 5);
  const loss = lossPercent === null ? null : Math.round(lossPercent);
  return { level: levelOf(ping, loss), pingMs: ping, lossPercent: loss };
}

/** The quality shown for one connection, from its recent readings (oldest first). */
export function qualityFrom(samples: StatsSample[]) {
  if (samples.length === 0) return null;
  const pings = samples.map((sample) => sample.pingMs).filter((value): value is number => value !== null);
  const outgoing = samples.map((sample) => sample.outgoingLoss).filter((value): value is number => value !== null);
  const losses = [
    incomingLoss(samples),
    outgoing.length ? (outgoing.reduce((sum, value) => sum + value, 0) / outgoing.length) * 100 : null,
  ].filter((value): value is number => value !== null);
  return describe(median(pings), losses.length ? Math.max(...losses) : null);
}

/**
 * This member's own connection: the middle value across everyone, so one member
 * with trouble does not make it look bad.
 */
export function ownQuality(peers: ConnectionQuality[]) {
  if (peers.length === 0) return null;
  if (peers.every((peer) => peer.disconnected)) return DISCONNECTED;
  const values = (pick: (peer: ConnectionQuality) => number | null) => peers.map(pick).filter((value): value is number => value !== null);
  return describe(median(values((peer) => peer.pingMs)), median(values((peer) => peer.lossPercent)));
}
