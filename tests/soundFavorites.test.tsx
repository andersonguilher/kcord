// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SoundboardPanel } from "../src/components/soundboard.tsx";
import { SOUND_FAVORITES_KEY } from "../src/hooks/useSoundFavorites.ts";

const sounds = ["Aplauso", "Buzina", "Trem"].map((name, index) => ({ id: `90000000000000000${index}`, name, volume: 1, emoji: "📣", emojiUrl: null }));

function mount(props: Partial<Parameters<typeof SoundboardPanel>[0]> = {}) {
  const onPlay = vi.fn();
  const view = render(<SoundboardPanel sounds={sounds} volume={100} blockedReason="" canManage={false} onVolumeChange={() => {}} onPlay={onPlay} onClose={() => {}} {...props} />);
  const order = () => [...view.container.querySelectorAll(".soundboard-grid .sound-item > button:first-child")].map((button) => button.getAttribute("title"));
  return { ...view, onPlay, order };
}
const star = (name: string) => screen.getByRole("button", { name: `Favorito: ${name}` });

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("favourite sound effects", () => {
  it("moves starred effects to the top, keeping the community order inside each group", () => {
    const { order, onPlay } = mount();
    expect(order()).toEqual(["Aplauso", "Buzina", "Trem"]);
    fireEvent.click(star("Trem"));
    fireEvent.click(star("Buzina"));
    expect(order()).toEqual(["Buzina", "Trem", "Aplauso"]);
    expect(star("Trem").getAttribute("aria-pressed")).toBe("true");
    expect(onPlay).not.toHaveBeenCalled();
    fireEvent.click(star("Buzina"));
    expect(order()).toEqual(["Trem", "Aplauso", "Buzina"]);
  });

  it("remembers them the next time the panel opens", () => {
    const first = mount();
    fireEvent.click(star("Trem"));
    first.unmount();
    expect(JSON.parse(localStorage.getItem(SOUND_FAVORITES_KEY) ?? "[]")).toEqual([sounds[2].id]);
    expect(mount().order()).toEqual(["Trem", "Aplauso", "Buzina"]);
  });

  it("can star an effect while playing is blocked", () => {
    const { order } = mount({ blockedReason: "Ligue o microfone para usar os efeitos." });
    fireEvent.click(star("Buzina"));
    expect(order()[0]).toBe("Buzina");
  });

  it("starts empty when the saved list is broken", () => {
    localStorage.setItem(SOUND_FAVORITES_KEY, "{");
    expect(mount().order()).toEqual(["Aplauso", "Buzina", "Trem"]);
  });
});
