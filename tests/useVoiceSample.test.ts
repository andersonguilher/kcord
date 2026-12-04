// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorder = { sampleRate: 48_000, setCapturing: vi.fn(), stop: vi.fn() };
vi.mock("../src/lib/voiceSample.ts", () => ({
  createVoiceSampleRecorder: vi.fn(async () => recorder),
  encodeVoiceSampleWav: vi.fn(() => new Blob()),
}));

const { useVoiceSample, VOICE_SAMPLE_INDICATOR_LINGER_MS } = await import("../src/hooks/useVoiceSample.ts");

const stream = { current: {} as MediaStream };
const props = (speaking: boolean, voiceChannel: string | null = "cafe") => ({
  authenticated: true, voiceChannel, inAfkChannel: false, localAudioRef: stream, microphoneVersion: 1, speaking,
});

async function mount(consent: "accepted" | "declined" | null) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ consent, seconds: null }))));
  const view = renderHook((current: ReturnType<typeof props>) => useVoiceSample(current), { initialProps: props(false) });
  // Lets the status request and the recorder setup settle.
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  recorder.setCapturing.mockClear();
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

  it("never shows without consent", async () => {
    const { result, rerender } = await mount("declined");
    rerender(props(true));
    expect(result.current.recording).toBe(false);
    expect(result.current.indicatorVisible).toBe(false);
  });
});
