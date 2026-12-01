import { useCallback, useEffect, useRef, useState } from "react";

/** True for a message that is meant as a command, so it is run instead of sent. */
export const isCommandText = (text: string) => /^\s*\/metar(\s|$)/i.test(text);

/** Where "/" is just a character being typed. A slider or checkbox takes no text. */
function takesText(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  if (element?.isContentEditable || element?.tagName === "TEXTAREA" || element?.tagName === "SELECT") return true;
  return element?.tagName === "INPUT" && !["range", "checkbox", "radio", "button"].includes((element as HTMLInputElement).type);
}

/**
 * The command list opened by typing "/" anywhere in the app. `session` changes on
 * every opening, so the list starts over with what was asked.
 */
export function useCommandPalette({ enabled, pushToTalkKey }: {
  enabled: boolean;
  /** The push-to-talk key code while that mode is on: pressing it talks and opens nothing. */
  pushToTalkKey: string | null;
}) {
  const [command, setCommand] = useState<{ session: number; text: string } | null>(null);
  const previousFocusRef = useRef<Element | null>(null);

  const openCommands = useCallback((text = "/") => {
    setCommand((current) => {
      if (!current) previousFocusRef.current = document.activeElement;
      return { session: (current?.session ?? 0) + 1, text };
    });
  }, []);

  const closeCommands = useCallback(() => {
    setCommand(null);
    const previous = previousFocusRef.current;
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.repeat || event.metaKey) return;
      // Some layouts type "/" with AltGr, which Windows reports as Ctrl+Alt.
      if ((event.ctrlKey || event.altKey) && !event.getModifierState("AltGraph")) return;
      if (event.code === pushToTalkKey || takesText(event.target)) return;
      // A dialog or the full screen view is on top: the list would open behind it.
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      openCommands();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled, pushToTalkKey, openCommands]);

  return { command, openCommands, closeCommands };
}
