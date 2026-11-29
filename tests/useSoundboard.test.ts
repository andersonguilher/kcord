// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOUNDBOARD_VOLUME_KEY, useSoundboard } from "../src/hooks/useSoundboard.ts";

type FakeAudio = { source: string; currentTime: number; volume: number; sinkId?: string; played: boolean; paused: boolean; listeners: Map<string, () => void> };

let instances: FakeAudio[];
const sound = { id: "900000000000000001", name: "Buzina", volume: 0.5, emoji: "📣", emojiUrl: null };

beforeEach(() => {
  instances = [];
  localStorage.clear();
  vi.stubGlobal(
    "Audio",
    class {
      source: string;
      volume = 1;
      currentTime = 0;
      sinkId?: string;
      played = false;
      paused = false;
      listeners = new Map<string, () => void>();
      constructor(source: string) {
        this.source = source;
        instances.push(this as unknown as FakeAudio);
      }
      setSinkId(id: string) {
        this.sinkId = id;
        return Promise.resolve();
      }
      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, listener);
      }
      pause() {
        this.paused = true;
      }
      play() {
        this.played = true;
        return Promise.resolve();
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const defaults = {
  outputDeviceId: "",
  outputVolume: 100,
  deafened: false,
  voiceChannel: "cafe" as string | null,
  volumeForPeer: () => 100,
};

function setup(options: Partial<typeof defaults> = {}) {
  const hook = renderHook((props) => useSoundboard(props), { initialProps: { ...defaults, ...options } });
  const others = Array.from({ length: 7 }, (_, index) => ({ ...sound, id: `90000000000000001${index}` }));
  act(() => hook.result.current.setSounds([sound, ...others]));
  const receive = (peerId = "peer-1", soundId = sound.id) => act(async () => hook.result.current.onSoundPlayed({ soundId, peerId }));
  return { ...hook, receive };
}

describe("useSoundboard", () => {
  it("plays on the chosen output, combining every volume", async () => {
    localStorage.setItem(SOUNDBOARD_VOLUME_KEY, "50");
    const { receive } = setup({ outputDeviceId: "out-2", outputVolume: 80, volumeForPeer: () => 50 });
    await receive();
    expect(instances[0]).toMatchObject({ source: `/api/soundboard/sounds/${sound.id}/audio`, sinkId: "out-2", played: true });
    expect(instances[0].volume).toBeCloseTo(0.8 * 0.5 * 0.5 * 0.5);
  });

  it("shows who is playing until the sound ends", async () => {
    const { result, receive } = setup();
    await receive("peer-2");
    expect(result.current.playingByPeer["peer-2"]).toEqual(sound);
    act(() => instances[0].listeners.get("ended")?.());
    expect(result.current.playingByPeer).toEqual({});
  });

  it("stays silent when deafened or with the effects volume at zero, but still shows the sender", async () => {
    const deafened = setup({ deafened: true });
    await deafened.receive();
    act(() => deafened.result.current.setEffectsVolume(0));
    deafened.rerender(defaults);
    await deafened.receive();
    expect(instances).toHaveLength(0);
    expect(deafened.result.current.playingByPeer["peer-1"]).toEqual(sound);
  });

  it("ignores unknown sounds and anything received outside a call", async () => {
    const outside = setup({ voiceChannel: null });
    await outside.receive();
    const inside = setup();
    await act(async () => inside.result.current.onSoundPlayed({ soundId: "123", peerId: "peer-1" }));
    expect(instances).toHaveLength(0);
  });

  it("stops what is playing when leaving the room or deafening", async () => {
    const { result, rerender, receive } = setup();
    await receive();
    rerender({ ...defaults, deafened: true });
    expect(instances[0].paused).toBe(true);

    rerender(defaults);
    await receive();
    rerender({ ...defaults, voiceChannel: null });
    expect(instances[1].paused).toBe(true);
    expect(result.current.playingByPeer).toEqual({});
  });

  it("limits how many sounds overlap", async () => {
    const { receive } = setup();
    for (let index = 0; index < 7; index += 1) await receive(`peer-${index}`, `90000000000000001${index}`);
    expect(instances.filter((audio) => audio.paused)).toEqual([instances[0]]);
  });

  it("starts an effect over instead of stacking it, whoever plays it again", async () => {
    const { result, receive } = setup();
    await receive("peer-1");
    await receive("peer-1");
    expect(instances.map((audio) => audio.paused)).toEqual([true, false]);
    await receive("peer-2");
    expect(instances.map((audio) => audio.paused)).toEqual([true, true, false]);
    expect(Object.keys(result.current.playingByPeer)).toEqual(["peer-2"]);
  });

  it("lets different effects play together, keeping the badge until the last one ends", async () => {
    const { result, receive } = setup();
    await receive("peer-1");
    await receive("peer-1", "900000000000000010");
    expect(instances.map((audio) => audio.paused)).toEqual([false, false]);
    act(() => instances[0].listeners.get("ended")?.());
    expect(result.current.playingByPeer["peer-1"]).toBeDefined();
    act(() => instances[1].listeners.get("ended")?.());
    expect(result.current.playingByPeer).toEqual({});
  });

  it("cuts an effect that runs past the length limit", async () => {
    const { result, receive } = setup();
    await receive();
    instances[0].currentTime = 29;
    act(() => instances[0].listeners.get("timeupdate")?.());
    expect(instances[0].paused).toBe(false);
    instances[0].currentTime = 30.6;
    act(() => instances[0].listeners.get("timeupdate")?.());
    expect(instances[0].paused).toBe(true);
    expect(result.current.playingByPeer).toEqual({});
  });

  it("remembers the effects volume", () => {
    const { result } = setup();
    act(() => result.current.setEffectsVolume(35));
    expect(localStorage.getItem(SOUNDBOARD_VOLUME_KEY)).toBe("35");
  });
});
