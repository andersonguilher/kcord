// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STREAM_VOLUMES_KEY, useStreamVolumes } from "../src/hooks/useStreamVolumes.ts";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("volume of a watched screen", () => {
  it("is full and unmuted until chosen, whatever the member's voice volume is", () => {
    localStorage.setItem("kafcord:user-volumes", JSON.stringify({ a: 20 }));
    const { result } = renderHook(useStreamVolumes);
    expect(result.current.streamVolume("a")).toEqual({ volume: 100, muted: false });
  });

  it("is kept per member and restored on the next visit", () => {
    const first = renderHook(useStreamVolumes);
    act(() => first.result.current.setStreamVolume("a", 30));
    expect(first.result.current.streamVolume("b").volume).toBe(100);
    first.unmount();
    const { result } = renderHook(useStreamVolumes);
    expect(result.current.streamVolume("a")).toEqual({ volume: 30, muted: false });
  });

  it("mutes and brings the chosen volume back", () => {
    const { result } = renderHook(useStreamVolumes);
    act(() => result.current.setStreamVolume("a", 40));
    act(() => result.current.toggleStreamMute("a"));
    expect(result.current.streamVolume("a")).toEqual({ volume: 40, muted: true });
    act(() => result.current.toggleStreamMute("a"));
    expect(result.current.streamVolume("a")).toEqual({ volume: 40, muted: false });
  });

  it("unmutes when a volume is chosen, and goes to full volume when unmuted from zero", () => {
    const { result } = renderHook(useStreamVolumes);
    act(() => result.current.toggleStreamMute("a"));
    act(() => result.current.setStreamVolume("a", 60));
    expect(result.current.streamVolume("a")).toEqual({ volume: 60, muted: false });
    act(() => result.current.setStreamVolume("a", 0));
    act(() => result.current.toggleStreamMute("a"));
    expect(result.current.streamVolume("a")).toEqual({ volume: 100, muted: false });
  });

  it("ignores saved values it cannot play", () => {
    localStorage.setItem(STREAM_VOLUMES_KEY, JSON.stringify({ a: { volume: 500 }, b: { volume: -2, muted: true }, c: { volume: "alto" }, d: null }));
    const { result } = renderHook(useStreamVolumes);
    expect(result.current.streamVolume("a")).toEqual({ volume: 100, muted: false });
    expect(result.current.streamVolume("b")).toEqual({ volume: 0, muted: true });
    expect(result.current.streamVolume("c")).toEqual({ volume: 100, muted: false });
    expect(result.current.streamVolume("d")).toEqual({ volume: 100, muted: false });
  });

  it("starts clean when the saved text is broken", () => {
    localStorage.setItem(STREAM_VOLUMES_KEY, "{");
    const { result } = renderHook(useStreamVolumes);
    expect(result.current.streamVolume("a")).toEqual({ volume: 100, muted: false });
  });
});
