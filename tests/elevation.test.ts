import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { isElevated } = createRequire(import.meta.url)("../electron/elevation.cjs") as {
  isElevated: (options: { platform: string; loadKoffi: () => unknown }) => boolean;
};

function koffiAnswering(answer: number) {
  const func = vi.fn(() => () => answer);
  const load = vi.fn(() => ({ func }));
  return { load, func };
}

describe("isElevated", () => {
  it("asks Windows whether the process has administrator rights", () => {
    const admin = koffiAnswering(1);
    expect(isElevated({ platform: "win32", loadKoffi: () => admin })).toBe(true);
    expect(admin.load).toHaveBeenCalledWith("shell32.dll");
    expect(isElevated({ platform: "win32", loadKoffi: () => koffiAnswering(0) })).toBe(false);
  });

  it("is false outside Windows without loading anything", () => {
    const loadKoffi = vi.fn();
    expect(isElevated({ platform: "linux", loadKoffi })).toBe(false);
    expect(loadKoffi).not.toHaveBeenCalled();
  });
});
