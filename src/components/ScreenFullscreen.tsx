import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CallIcon, StreamVideo } from "./common";

export const CONTROLS_HIDE_DELAY_MS = 3_000;

/**
 * Another member's screen over the whole display. The overlay fills the window by
 * itself, so it still works where the Fullscreen API is missing (iPhone) or never
 * answers (desktop builds older than the "fullscreen" permission).
 */
export function ScreenFullscreen({ name, stream, thumbnail, resolutionHeight, onClose, onStopWatching, children }: {
  name: string;
  /** Null while the video is still connecting. */
  stream: MediaStream | null;
  thumbnail: string;
  resolutionHeight?: number | null;
  onClose: () => void;
  onStopWatching: () => void;
  /** Call controls shown beside the viewer's own buttons. */
  children?: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const hideTimerRef = useRef<number | undefined>(undefined);
  const [controlsVisible, setControlsVisible] = useState(true);

  const revealControls = useCallback(() => {
    window.clearTimeout(hideTimerRef.current);
    setControlsVisible(true);
    hideTimerRef.current = window.setTimeout(() => setControlsVisible(false), CONTROLS_HIDE_DELAY_MS);
  }, []);

  useEffect(() => {
    revealControls();
    return () => window.clearTimeout(hideTimerRef.current);
  }, [revealControls]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const previousFocus = document.activeElement;
    // Phones rotate to the shape of a shared screen; other devices refuse, which is fine.
    const orientation = window.screen.orientation as (ScreenOrientation & { lock?: (type: "landscape") => Promise<void> }) | undefined;
    let entered = false;
    const handleFullscreenChange = () => {
      if (document.fullscreenElement === root) {
        entered = true;
        void orientation?.lock?.("landscape").catch(() => undefined);
      } else if (entered) {
        // Left through Esc, F11 or the system gesture.
        entered = false;
        onCloseRef.current();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      revealControls();
      if (event.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("keydown", handleKeyDown);
    root.focus();
    void root.requestFullscreen?.().catch(() => undefined);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      window.removeEventListener("keydown", handleKeyDown);
      if (entered) orientation?.unlock?.();
      if (document.fullscreenElement === root) void document.exitFullscreen().catch(() => undefined);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [revealControls]);

  return createPortal(
    <div
      ref={rootRef}
      className={`screen-viewer ${controlsVisible ? "" : "idle"}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Tela de ${name} em tela cheia`}
      tabIndex={-1}
      onPointerMove={revealControls}
      onPointerDown={revealControls}
      onFocus={revealControls}
    >
      <div className="screen-viewer-stage" role="presentation" onDoubleClick={onClose}>
        {stream ? (
          <StreamVideo stream={stream} label={`Tela de ${name} ampliada`} muted />
        ) : (
          <>
            <img src={thumbnail} alt={`Prévia da tela de ${name}`} />
            <span className="screen-viewer-status" role="status">Conectando…</span>
          </>
        )}
      </div>
      <header className="screen-viewer-header">
        <span className="screen-viewer-live">AO VIVO</span>
        <strong>{name}</strong>
        {resolutionHeight ? <small>{resolutionHeight}P</small> : null}
        {stream && stream.getAudioTracks().length === 0 && <em title={`${name} está transmitindo sem o som do computador.`}>SEM ÁUDIO</em>}
      </header>
      <footer className="screen-viewer-controls">
        {children}
        <button type="button" className="screen-viewer-stop" onClick={onStopWatching}>Parar de assistir</button>
        <button type="button" title="Sair da tela cheia (Esc)" aria-label="Sair da tela cheia" onClick={onClose}><CallIcon kind="shrink" /></button>
      </footer>
    </div>,
    document.body,
  );
}
