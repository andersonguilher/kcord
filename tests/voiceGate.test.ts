import { describe, expect, it } from "vitest";
import { createVoiceGate, voiceGateThreshold, voiceGateWorkletSource } from "../src/lib/voiceGate.ts";

const SAMPLE_RATE = 48_000;
const BLOCK = 128;

type Processor = {
  port: { onmessage: (event: { data: unknown }) => void; postMessage: (message: unknown) => void };
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
};

/** Runs the worklet code as the audio thread would, block by block. */
function loadGate(sensitivity = 55, gating = true) {
  const messages: unknown[] = [];
  let Gate: (new (options: unknown) => Processor) | undefined;
  class FakeProcessor {
    port = { onmessage: () => undefined, postMessage: (message: unknown) => { messages.push(message); } };
  }
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", voiceGateWorkletSource)(
    FakeProcessor,
    (_name: string, processor: new (options: unknown) => Processor) => { Gate = processor; },
    SAMPLE_RATE,
  );
  const gate = new (Gate as new (options: unknown) => Processor)({ processorOptions: { threshold: voiceGateThreshold(sensitivity), gating } });
  /** Feeds a constant level for `ms` milliseconds and returns the output. */
  const feed = (level: number, ms: number) => {
    const blocks = Math.ceil((ms / 1000) * SAMPLE_RATE / BLOCK);
    const out = new Float32Array(blocks * BLOCK);
    for (let index = 0; index < blocks; index += 1) {
      const output = new Float32Array(BLOCK);
      gate.process([[new Float32Array(BLOCK).fill(level)]], [[output]]);
      out.set(output, index * BLOCK);
    }
    return out;
  };
  return { gate, messages, feed };
}

const loud = 0.2;
const quiet = 0.001;
const last = (samples: Float32Array) => samples[samples.length - 1];

describe("voice gate threshold", () => {
  it("goes from -25 dBFS to -60 dBFS as the sensitivity rises, within the slider range", () => {
    expect(20 * Math.log10(voiceGateThreshold(0))).toBeCloseTo(-25);
    expect(20 * Math.log10(voiceGateThreshold(100))).toBeCloseTo(-60);
    expect(voiceGateThreshold(-10)).toBe(voiceGateThreshold(0));
    expect(voiceGateThreshold(500)).toBe(voiceGateThreshold(100));
  });
});

describe("voice gate processing", () => {
  it("sends silence while the input stays below the threshold", () => {
    const { feed, messages } = loadGate();
    expect(feed(quiet, 500).every((sample) => sample === 0)).toBe(true);
    expect(messages).toEqual([]);
  });

  it("opens for speech and reports it", () => {
    const { feed, messages } = loadGate();
    expect(last(feed(loud, 100))).toBeCloseTo(loud);
    expect(messages).toEqual([true]);
  });

  it("delays the audio by 20 ms, so the start of a word is not cut", () => {
    const { feed } = loadGate();
    const out = feed(loud, 100);
    const firstSound = out.findIndex((sample) => sample !== 0);
    expect(firstSound).toBe(SAMPLE_RATE * 0.02);
    // Already fully open when the delayed start of the word comes out.
    expect(out[firstSound]).toBeCloseTo(loud);
  });

  it("stays open through a short pause and closes after a longer silence", () => {
    const { feed, messages } = loadGate();
    feed(loud, 100);
    feed(0, 200);
    expect(messages).toEqual([true]);
    const out = feed(quiet, 400);
    expect(messages).toEqual([true, false]);
    expect(last(out)).toBe(0);
  });

  it("keeps an open gate open for sounds down to half of the threshold", () => {
    const softer = voiceGateThreshold(55) * 0.7;
    const closed = loadGate();
    closed.feed(softer, 500);
    expect(closed.messages).toEqual([]);
    const open = loadGate();
    open.feed(loud, 100);
    open.feed(softer, 1000);
    expect(open.messages).toEqual([true]);
  });

  it("passes everything when not gating, and still detects speech", () => {
    const { feed, messages } = loadGate(55, false);
    expect(last(feed(quiet, 100))).toBeCloseTo(quiet);
    expect(messages).toEqual([]);
    feed(loud, 100);
    expect(messages).toEqual([true]);
  });

  it("applies new settings while running", () => {
    const { gate, feed } = loadGate(0);
    const medium = 0.02;
    expect(last(feed(medium, 200))).toBe(0);
    gate.port.onmessage({ data: { threshold: voiceGateThreshold(100), gating: true } });
    expect(last(feed(medium, 200))).toBeCloseTo(medium);
  });

  it("ends the processor when told to stop", () => {
    const { gate } = loadGate();
    gate.port.onmessage({ data: { stop: true } });
    expect(gate.process([[new Float32Array(BLOCK)]], [[new Float32Array(BLOCK)]])).toBe(false);
  });
});

describe("creating the gate", () => {
  it("resolves with null without AudioWorklet support", async () => {
    expect(await createVoiceGate({} as AudioContext, { sensitivity: 55, gating: true })).toBeNull();
  });

  it("resolves with null when the worklet cannot be loaded", async () => {
    const context = { audioWorklet: { addModule: () => Promise.reject(new Error("blocked")) } } as unknown as AudioContext;
    expect(await createVoiceGate(context, { sensitivity: 55, gating: true })).toBeNull();
  });
});
