import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachVoiceFilter, type VoiceFilterStatus } from "../src/lib/voiceFilter.ts";

const library = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@workadventure/noise-suppression/deepfilternet", () => ({ createDeepFilterNetAudioWorklet: library.create }));

const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
let statuses: VoiceFilterStatus[];
let from: ReturnType<typeof node> & { context: unknown };
let to: ReturnType<typeof node>;
let filter: { node: ReturnType<typeof node> & { onprocessorerror?: () => void }; ready: Promise<unknown>; dispose: ReturnType<typeof vi.fn> };

function attach(context: unknown = { sampleRate: 48_000, audioWorklet: {} }) {
  from.context = context;
  return attachVoiceFilter(from as unknown as AudioNode, to as unknown as AudioNode, (status) => statuses.push(status));
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  statuses = [];
  from = { ...node(), context: undefined };
  to = node();
  filter = { node: node(), ready: Promise.resolve(), dispose: vi.fn() };
  library.create.mockReset().mockImplementation(() => Promise.resolve(filter));
});

afterEach(() => vi.clearAllMocks());

describe("voice filter", () => {
  it("is unavailable at another sample rate or without AudioWorklet, leaving the audio alone", () => {
    attach({ sampleRate: 44_100, audioWorklet: {} });
    attach({ sampleRate: 48_000 });
    expect(statuses).toEqual(["unavailable", "unavailable"]);
    expect(library.create).not.toHaveBeenCalled();
    expect(from.disconnect).not.toHaveBeenCalled();
  });

  it("routes the audio through the filter only once the model is ready", async () => {
    let ready: () => void = () => undefined;
    filter.ready = new Promise<void>((resolve) => { ready = resolve; });
    attach();
    await settle();
    expect(statuses).toEqual(["loading"]);
    expect(from.disconnect).not.toHaveBeenCalled();
    ready();
    await settle();
    expect(from.connect).toHaveBeenCalledWith(filter.node);
    expect(filter.node.connect).toHaveBeenCalledWith(to);
    expect(from.disconnect).toHaveBeenCalledWith(to);
    expect(statuses).toEqual(["loading", "active"]);
  });

  it("asks for strong attenuation", async () => {
    attach();
    await settle();
    expect(library.create).toHaveBeenCalledWith(from.context, expect.objectContaining({ speechAttenuationDb: 40, pauseAttenuationDb: 80, minSpeechFrames: 2 }));
  });

  it("restores the direct connection when removed, only once", async () => {
    const detach = attach();
    await settle();
    detach();
    detach();
    expect(from.connect).toHaveBeenLastCalledWith(to);
    expect(from.disconnect).toHaveBeenLastCalledWith(filter.node);
    expect(filter.dispose).toHaveBeenCalledTimes(1);
  });

  it("never connects a filter that was removed while loading", async () => {
    let ready: () => void = () => undefined;
    filter.ready = new Promise<void>((resolve) => { ready = resolve; });
    const detach = attach();
    await settle();
    detach();
    ready();
    await settle();
    expect(from.connect).not.toHaveBeenCalled();
    expect(filter.dispose).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual(["loading"]);
  });

  it("keeps the unfiltered audio when the model cannot load", async () => {
    library.create.mockImplementation(() => Promise.reject(new Error("offline")));
    attach();
    await settle();
    expect(statuses).toEqual(["loading", "unavailable"]);
    expect(from.disconnect).not.toHaveBeenCalled();
  });

  it("goes back to the unfiltered audio when the computer cannot keep up", async () => {
    attach();
    await settle();
    library.create.mock.calls[0][1].onOverload(0.9);
    expect(from.connect).toHaveBeenLastCalledWith(to);
    expect(filter.dispose).toHaveBeenCalled();
    expect(statuses.at(-1)).toBe("overloaded");
  });

  it("goes back to the unfiltered audio when the processor crashes", async () => {
    attach();
    await settle();
    filter.node.onprocessorerror?.();
    expect(from.connect).toHaveBeenLastCalledWith(to);
    expect(statuses.at(-1)).toBe("unavailable");
  });
});
