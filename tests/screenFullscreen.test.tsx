// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTROLS_HIDE_DELAY_MS, ScreenFullscreen } from "../src/components/ScreenFullscreen.tsx";

let fullscreenElement: Element | null;
let requestFullscreen: ReturnType<typeof vi.fn>;
let exitFullscreen: ReturnType<typeof vi.fn>;

const changeFullscreen = (element: Element | null) => act(() => {
  fullscreenElement = element;
  document.dispatchEvent(new Event("fullscreenchange"));
});

function mount(props: Partial<Parameters<typeof ScreenFullscreen>[0]> = {}) {
  const onClose = vi.fn();
  const onStopWatching = vi.fn();
  const view = render(<ScreenFullscreen name="Ana" stream={null} thumbnail="data:image/png;base64,AA" onClose={onClose} onStopWatching={onStopWatching} {...props} />);
  return { ...view, onClose, onStopWatching, dialog: screen.getByRole("dialog") };
}

beforeEach(() => {
  fullscreenElement = null;
  requestFullscreen = vi.fn(() => Promise.resolve());
  exitFullscreen = vi.fn(() => Promise.resolve());
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreenElement });
  Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exitFullscreen });
  Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, writable: true, value: requestFullscreen });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("watching a screen in full screen", () => {
  it("asks for the whole display and shows the preview while connecting", () => {
    const { dialog } = mount();
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(dialog.getAttribute("aria-label")).toBe("Tela de Ana em tela cheia");
    expect(screen.getByRole("status").textContent).toBe("Conectando…");
    expect(screen.getByAltText("Prévia da tela de Ana")).toBeTruthy();
  });

  it("closes with Escape, the exit button and a double click on the screen", () => {
    const { onClose, dialog } = mount();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Sair da tela cheia" }));
    fireEvent.doubleClick(dialog.querySelector(".screen-viewer-stage") as Element);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("stops watching from its own control", () => {
    const { onStopWatching } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Parar de assistir" }));
    expect(onStopWatching).toHaveBeenCalledTimes(1);
  });

  it("closes when the browser leaves full screen, not when another element changes it", () => {
    const { onClose, dialog } = mount();
    changeFullscreen(null);
    expect(onClose).not.toHaveBeenCalled();
    changeFullscreen(dialog);
    changeFullscreen(null);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves full screen when it is removed, such as when the live ends", () => {
    const { unmount, dialog } = mount();
    changeFullscreen(dialog);
    unmount();
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
  });

  it("still covers the window where the Fullscreen API is missing", () => {
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, writable: true, value: undefined });
    const { unmount, onClose } = mount();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(exitFullscreen).not.toHaveBeenCalled();
  });

  it("hides the controls when idle and brings them back on movement", () => {
    vi.useFakeTimers();
    const { dialog } = mount();
    expect(dialog.classList.contains("idle")).toBe(false);
    act(() => { vi.advanceTimersByTime(CONTROLS_HIDE_DELAY_MS); });
    expect(dialog.classList.contains("idle")).toBe(true);
    fireEvent.pointerMove(dialog);
    expect(dialog.classList.contains("idle")).toBe(false);
  });
});
