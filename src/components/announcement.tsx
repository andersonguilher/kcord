import { useEffect, useRef } from "react";
import type { Announcement } from "../../shared/announcements";

/** A new feature, shown once: what it is for, how to use it, and a way to try it. */
export function AnnouncementDialog({ announcement, remaining, onClose, onTry }: {
  announcement: Announcement;
  /** Entries still to show, this one included. */
  remaining: number;
  /** Called with the id of the entry closed; it is not shown again. */
  onClose: (id: string) => void;
  /** Called after onClose, with the command to open. */
  onTry: (command: string) => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  // Keyed by entry: each one mounts anew, so focus once.
  useEffect(() => { closeRef.current?.focus(); }, []);
  const { id, action } = announcement;
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(id); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [id, onClose]);

  const titleId = `announcement-${id}-title`;
  const more = remaining - 1;
  return (
    <div className="modal-backdrop" role="presentation">
      <section className="announcement-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <figure>
          <img src={announcement.image.src} alt={announcement.image.alt} />
        </figure>
        <div className="announcement-body">
          <header>
            <span>NOVIDADE</span>
            <button type="button" className="dialog-close" onClick={() => onClose(id)} aria-label="Fechar novidade">×</button>
          </header>
          <h2 id={titleId}>{announcement.title}</h2>
          <p>{announcement.purpose}</p>
          {announcement.howTo && announcement.howTo.length > 0 && (
            <>
              <h3>Como usar</h3>
              <ol>{announcement.howTo.map((step) => <li key={step}>{step}</li>)}</ol>
            </>
          )}
          <footer>
            {more > 0 && <small>Mais {more} {more === 1 ? "novidade" : "novidades"}</small>}
            {action && (
              <button type="button" className="secondary" onClick={() => { onClose(id); onTry(action.command); }}>{action.label}</button>
            )}
            <button type="button" ref={closeRef} onClick={() => onClose(id)}>{more > 0 ? "Próxima" : "Entendi"}</button>
          </footer>
        </div>
      </section>
    </div>
  );
}
