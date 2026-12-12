// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorder = { sampleRate: 48_000, setCapturing: vi.fn(), stop: vi.fn() };
let speak: (phrase: Float32Array) => void = () => undefined;
const encoded: Float32Array[][] = [];
vi.mock("../src/lib/voiceSample.ts", () => ({
  createVoiceSampleRecorder: vi.fn(async (_stream: MediaStream, onPhrase: (phrase: Float32Array) => void) => {
    speak = onPhrase;
    return recorder;
  }),
  encodeVoiceSampleWav: vi.fn((phrases: Float32Array[]) => {
    encoded.push([...phrases]);
    return new Blob();
  }),
}));

const device = new Map<string, Float32Array[]>();
vi.mock("../src/lib/voiceSampleStorage.ts", () => ({
  loadVoicePhrases: vi.fn(async (owner: string) => device.has(owner) ? { sampleRate: 48_000, phrases: [...device.get(owner) ?? []] } : null),
  saveVoicePhrase: vi.fn(async (owner: string, _rate: number, phrase: Float32Array) => { device.set(owner, [...device.get(owner) ?? [], phrase]); }),
  clearVoicePhrases: vi.fn(async (owner: string) => { device.delete(owner); }),
}));

const { useVoiceSample, VOICE_SAMPLE_INDICATOR_LINGER_MS, VOICE_SAMPLE_RETRY_MS, VOICE_SAMPLE_UPLOAD_MAX_SECONDS } = await import("../src/hooks/useVoiceSample.ts");

const stream = { current: {} as MediaStream };
const props = (speaking: boolean, voiceChannel: string | null = "cafe") => ({
  authenticated: true, owner: "ana", voiceChannel, inAfkChannel: false, localAudioRef: stream, microphoneVersion: 1, speaking,
});

async function mount(consent: "accepted" | "declined" | null, askAgain = false) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ consent, seconds: null, askAgain }))));
  const view = renderHook((current: ReturnType<typeof props>) => useVoiceSample(current), { initialProps: props(false) });
  // Lets the status request and the recorder setup settle.
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  recorder.setCapturing.mockClear();
  device.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("voice sample indicator", () => {
  it("shows only while the member speaks, and a moment after", async () => {
    const { result, rerender } = await mount("accepted");
    expect(result.current.recording).toBe(true);
    expect(result.current.indicatorVisible).toBe(false);

    rerender(props(true));
    expect(result.current.indicatorVisible).toBe(true);
    expect(recorder.setCapturing).toHaveBeenLastCalledWith(true);

    rerender(props(false));
    expect(result.current.indicatorVisible).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_SAMPLE_INDICATOR_LINGER_MS); });
    expect(result.current.indicatorVisible).toBe(false);
  });

  it("hides at once when the member leaves the call", async () => {
    const { result, rerender } = await mount("accepted");
    rerender(props(true));
    expect(result.current.indicatorVisible).toBe(true);
    rerender(props(true, null));
    expect(result.current.indicatorVisible).toBe(false);
  });

  it("invites again only a member the server asks about once more", async () => {
    expect((await mount("declined", true)).result.current.needsConsent).toBe(true);
    cleanup();
    expect((await mount("declined")).result.current.needsConsent).toBe(false);
    cleanup();
    expect((await mount(null)).result.current.needsConsent).toBe(true);
  });

  it("never shows without consent", async () => {
    const { result, rerender } = await mount("declined");
    rerender(props(true));
    expect(result.current.recording).toBe(false);
    expect(result.current.indicatorVisible).toBe(false);
  });
});

describe("voice sample upload", () => {
  const seconds = (value: number) => new Float32Array(Math.round(value * recorder.sampleRate));
  const lengthOf = (phrases: Float32Array[]) => phrases.reduce((total, phrase) => total + phrase.length, 0) / recorder.sampleRate;

  it("never lets the file grow past the limit, and waits before trying again", async () => {
    encoded.length = 0;
    await mount("accepted");
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "PUT"
      ? new Response(JSON.stringify({ error: "grande demais" }), { status: 413 })
      : new Response(JSON.stringify({ consent: "accepted", seconds: null, askAgain: false })));
    vi.stubGlobal("fetch", fetchMock);
    const puts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").length;

    // One phrase far longer than the limit: it is cut, and the upload fails.
    await act(async () => { speak(seconds(300)); await vi.advanceTimersByTimeAsync(0); });
    expect(puts()).toBe(1);
    expect(lengthOf(encoded[0])).toBeLessThanOrEqual(VOICE_SAMPLE_UPLOAD_MAX_SECONDS);

    // More speech right after the failure neither grows the file nor retries at once.
    await act(async () => { speak(seconds(5)); await vi.advanceTimersByTimeAsync(0); });
    expect(puts()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_SAMPLE_RETRY_MS); });
    await act(async () => { speak(seconds(5)); await vi.advanceTimersByTimeAsync(0); });
    expect(puts()).toBe(2);
    expect(lengthOf(encoded[1])).toBeLessThanOrEqual(VOICE_SAMPLE_UPLOAD_MAX_SECONDS);
  });

  it("keeps pauses inside the limit when there are many short phrases", async () => {
    encoded.length = 0;
    await mount("accepted");
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method === "PUT"
      ? new Response(JSON.stringify({ error: "falhou" }), { status: 500 })
      : new Response(JSON.stringify({ consent: "accepted", seconds: null, askAgain: false }))));
    for (let i = 0; i < 400; i += 1) speak(seconds(0.5));
    await act(async () => { await vi.advanceTimersByTimeAsync(VOICE_SAMPLE_RETRY_MS); });
    speak(seconds(0.5));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const last = encoded[encoded.length - 1];
    expect(lengthOf(last) + (last.length - 1) * 0.25).toBeLessThanOrEqual(VOICE_SAMPLE_UPLOAD_MAX_SECONDS);
  });
});

describe("voice sample kept on the device", () => {
  const seconds = (value: number) => new Float32Array(Math.round(value * recorder.sampleRate));

  it("carries on from where it stopped after the app is closed", async () => {
    const first = await mount("accepted");
    await act(async () => { speak(seconds(25)); await vi.advanceTimersByTimeAsync(0); });
    first.unmount();

    encoded.length = 0;
    const second = await mount("accepted");
    expect(second.result.current.collectedSeconds).toBe(25);
    await act(async () => { speak(seconds(40)); await vi.advanceTimersByTimeAsync(0); });
    expect(encoded[0].map((phrase) => phrase.length / recorder.sampleRate)).toEqual([25, 40]);
  });

  it("drops the end of a phrase that arrives after the sample was sent", async () => {
    const { result } = await mount("accepted");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ consent: "accepted", seconds: 61, askAgain: false }))));
    await act(async () => { speak(seconds(61)); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.phase).toBe("saved");
    await act(async () => { speak(seconds(2)); await vi.advanceTimersByTimeAsync(0); });
    expect(device.has("ana")).toBe(false);
    expect(result.current.collectedSeconds).toBe(0);
  });

  it("removes what was kept once consent is gone", async () => {
    device.set("ana", [seconds(10)]);
    await mount("declined");
    expect(device.has("ana")).toBe(false);
  });
});
