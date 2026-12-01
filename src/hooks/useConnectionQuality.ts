import { useEffect, useRef, useState, type RefObject } from "react";
import { DISCONNECTED, SAMPLES_KEPT, ownQuality, qualityFrom, readSample, type ConnectionQuality, type StatsSample } from "../lib/connectionQuality";

export const SAMPLE_EVERY_MS = 3_000;

type Qualities = Record<string, ConnectionQuality>;

/**
 * Reads the statistics of every peer-to-peer connection while in a voice room.
 * The answer is keyed by socket id, this member's own included. It is measured
 * on this device, so it describes the path between this member and each other one.
 */
export function useConnectionQuality({ peersRef, localPeerId, active }: {
  peersRef: RefObject<Map<string, RTCPeerConnection>>;
  localPeerId: () => string | undefined;
  /** True while in a voice room. */
  active: boolean;
}) {
  const [qualities, setQualities] = useState<Qualities>({});
  const localPeerIdRef = useRef(localPeerId);
  localPeerIdRef.current = localPeerId;

  useEffect(() => {
    if (!active) return undefined;
    // Keyed by the connection itself, so a rebuilt one starts over.
    const history = new WeakMap<RTCPeerConnection, StatsSample[]>();
    let stopped = false;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      const next: Qualities = {};
      await Promise.all([...(peersRef.current ?? [])].map(async ([peerId, peer]) => {
        if (peer.connectionState === "disconnected" || peer.connectionState === "failed") {
          history.delete(peer);
          next[peerId] = DISCONNECTED;
          return;
        }
        if (peer.connectionState !== "connected") return;
        const report = await peer.getStats().catch(() => null);
        if (!report) return;
        const samples = [...(history.get(peer) ?? []), readSample(report)].slice(-SAMPLES_KEPT);
        history.set(peer, samples);
        const quality = qualityFrom(samples);
        if (quality) next[peerId] = quality;
      }));
      reading = false;
      if (stopped) return;
      const own = ownQuality(Object.values(next));
      const localId = localPeerIdRef.current();
      if (own && localId) next[localId] = own;
      setQualities((current) => (sameQualities(current, next) ? current : next));
    };
    const intervalId = window.setInterval(() => void read(), SAMPLE_EVERY_MS);
    void read();
    return () => {
      stopped = true;
      window.clearInterval(intervalId);
      setQualities({});
    };
  }, [active, peersRef]);

  return qualities;
}

function sameQualities(a: Qualities, b: Qualities) {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => {
    const before = a[key];
    const now = b[key];
    return before?.pingMs === now.pingMs && before.lossPercent === now.lossPercent && before.level === now.level && before.disconnected === now.disconnected;
  });
}
