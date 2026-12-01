// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "../src/components/commandPalette.tsx";
import { isCommandText, useCommandPalette } from "../src/hooks/useCommandPalette.ts";

const report = { icao: "SBGR", name: "Guarulhos", raw: "METAR SBGR 010200Z 09007KT 9999 OVC009 20/19 Q1021", observedAt: null, temperatureC: 20, dewPointC: 19, windDirection: 90, windSpeedKt: 7, windGustKt: null, visibilityMiles: "6+", pressureHpa: 1021, clouds: [], flightCategory: "IFR" };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(report))));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("the command list", () => {
  function mount(initialText = "/") {
    const onClose = vi.fn();
    const view = render(<CommandPalette initialText={initialText} onClose={onClose} />);
    const input = screen.getByRole("textbox", { name: "Comando" }) as HTMLInputElement;
    const type = (value: string) => fireEvent.change(input, { target: { value } });
    const enter = () => fireEvent.submit(input.closest("form") as HTMLFormElement);
    return { ...view, input, type, enter, onClose };
  }

  it("suggests the commands as soon as it opens, with the field ready to type", () => {
    const { input } = mount();
    expect(screen.getByRole("button", { name: /\/metar ICAO/ })).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("completes the command with Enter, Tab or a click", () => {
    const { input, type, enter } = mount();
    enter();
    expect(input.value).toBe("/metar ");
    type("/me");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("/metar ");
    type("/");
    fireEvent.click(screen.getByRole("button", { name: /\/metar ICAO/ }));
    expect(input.value).toBe("/metar ");
  });

  it("shows the weather after Enter, and asks again for another airport", async () => {
    const { type, enter } = mount();
    type("/metar sbgr");
    expect(fetchMock).not.toHaveBeenCalled();
    enter();
    expect(await screen.findByRole("region", { name: "METAR de SBGR" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/metar/SBGR", { credentials: "same-origin" });
    type("/metar sbsp");
    enter();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/metar/SBSP", { credentials: "same-origin" });
  });

  it("answers a command that arrives complete", () => {
    mount("/metar SBRJ");
    expect(fetchMock).toHaveBeenCalledWith("/api/metar/SBRJ", { credentials: "same-origin" });
  });

  it("explains what is missing or unknown", () => {
    const { type, enter } = mount();
    type("/metar sb");
    enter();
    expect(screen.getByRole("alert").textContent).toContain("ICAO de 4 caracteres");
    type("/tempo");
    expect(screen.getByRole("status").textContent).toBe("Nenhum comando com esse nome.");
    enter();
    expect(screen.getByRole("alert").textContent).toBe("Comando desconhecido.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("closes with Escape, the close button and by erasing the slash", () => {
    const { type, onClose } = mount();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Fechar comandos" }));
    type("");
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe("opening the command list", () => {
  const mount = (options: Partial<Parameters<typeof useCommandPalette>[0]> = {}) => renderHook(() => useCommandPalette({ enabled: true, pushToTalkKey: null, ...options }));
  const press = (init: KeyboardEventInit = {}, target: EventTarget = window) => {
    const event = new KeyboardEvent("keydown", { key: "/", code: "IntlRo", bubbles: true, cancelable: true, ...init });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  const add = (html: string) => {
    document.body.innerHTML = html;
    return document.body.firstElementChild as HTMLElement;
  };

  it("opens when / is typed outside a text field", () => {
    const { result } = mount();
    expect(press().defaultPrevented).toBe(true);
    expect(result.current.command?.text).toBe("/");
  });

  it("still opens while a slider or a button has the focus", () => {
    const { result } = mount();
    press({}, add('<input type="range">'));
    expect(result.current.command).not.toBeNull();
  });

  it.each([
    ["a text field", '<input type="text">'],
    ["a field without a type", "<input>"],
    ["a text area", "<textarea></textarea>"],
  ])("leaves / alone in %s", (_name, html) => {
    const { result } = mount();
    expect(press({}, add(html)).defaultPrevented).toBe(false);
    expect(result.current.command).toBeNull();
  });

  it("leaves shortcuts, the push-to-talk key and other keys alone", () => {
    const { result } = mount({ pushToTalkKey: "IntlRo" });
    press();
    press({ code: "Slash", ctrlKey: true });
    press({ code: "Slash", metaKey: true });
    press({ code: "Slash", key: "a" });
    expect(result.current.command).toBeNull();
  });

  it("does not open behind a dialog, or before entering the community", () => {
    const behind = mount();
    add('<section aria-modal="true"></section>');
    press();
    expect(behind.result.current.command).toBeNull();
    behind.unmount();
    document.body.innerHTML = "";
    const outside = mount({ enabled: false });
    press();
    expect(outside.result.current.command).toBeNull();
  });

  it("starts over on a new request and gives the focus back when closed", () => {
    const button = add("<button>x</button>");
    button.focus();
    const { result } = mount();
    act(() => result.current.openCommands());
    const first = result.current.command?.session;
    button.blur();
    act(() => result.current.openCommands("/metar SBGR"));
    expect(result.current.command).toEqual({ session: (first ?? 0) + 1, text: "/metar SBGR" });
    act(() => result.current.closeCommands());
    expect(result.current.command).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("knows which messages are commands", () => {
    for (const text of ["/metar", "/metar SBGR", "  /METAR sb"]) expect(isCommandText(text)).toBe(true);
    for (const text of ["/metarSBGR", "/tmp/arquivo", "veja /metar SBGR", "/"]) expect(isCommandText(text)).toBe(false);
  });
});
