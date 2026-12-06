// @vitest-environment happy-dom
import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceShutdownGate } from "../src/components/ServiceShutdown.tsx";

function mockHealth(body: unknown, ok = true) {
  const fetchMock = vi.fn(() => Promise.resolve({ ok, json: () => Promise.resolve(body) } as Response));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// StrictMode runs effects twice in development; the gate must still reach the right answer.
const mount = () => render(
  <StrictMode>
    <ServiceShutdownGate><p>app</p></ServiceShutdownGate>
  </StrictMode>,
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("service shutdown gate", () => {
  it("shows the farewell screen and never mounts the app when the server is discontinued", async () => {
    mockHealth({ ok: true, discontinued: true });
    mount();
    await screen.findByRole("heading", { name: "Kafcord encerra suas atividades" });
    expect(screen.queryByText("app")).toBeNull();
    expect(screen.getByText(/pode desinstalar o aplicativo/i)).toBeTruthy();
  });

  it("mounts the app when the service is running", async () => {
    mockHealth({ ok: true, discontinued: false });
    mount();
    await screen.findByText("app");
    expect(screen.queryByRole("heading", { name: "Kafcord encerra suas atividades" })).toBeNull();
  });

  it("renders nothing, not the app, while the check is pending", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    const { container } = mount();
    expect(container.textContent).toBe("");
  });

  it("mounts the app when the health check fails", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    mount();
    await screen.findByText("app");
  });

  it("mounts the app when the health check answers an error status", async () => {
    mockHealth(null, false);
    mount();
    await screen.findByText("app");
  });

  it("gives up waiting after a few seconds and mounts the app", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    mount();
    expect(screen.queryByText("app")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4100);
    });
    expect(screen.getByText("app")).toBeTruthy();
  });
});
