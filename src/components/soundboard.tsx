import { useEffect, useState } from "react";
import type { SoundboardSound } from "../../shared/protocol";

export function SoundEmoji({ sound }: { sound: SoundboardSound }) {
  return sound.emojiUrl
    ? <img className="sound-emoji" src={sound.emojiUrl} alt="" referrerPolicy="no-referrer" />
    : <span className="sound-emoji" aria-hidden="true">{sound.emoji ?? "🔊"}</span>;
}

const searchable = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR");

/** The effects of the community, opened from the call controls. */
export function SoundboardPanel({ sounds, volume, blockedReason, onVolumeChange, onPlay, onClose }: {
  sounds: SoundboardSound[];
  volume: number;
  /** Why this member cannot play effects right now; empty when they can. */
  blockedReason: string;
  onVolumeChange: (volume: number) => void;
  onPlay: (soundId: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const query = searchable(search.trim());
  const visible = query ? sounds.filter((sound) => searchable(sound.name).includes(query)) : sounds;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <section className="soundboard-panel" role="dialog" aria-label="Efeitos sonoros">
      <header>
        <strong>Efeitos sonoros</strong>
        <button type="button" onClick={onClose} aria-label="Fechar efeitos sonoros">×</button>
      </header>
      {sounds.length > 0 && <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar efeito" aria-label="Buscar efeito" />}
      <label className="soundboard-volume">
        <span>Volume dos efeitos</span>
        <input type="range" min="0" max="100" value={volume} onChange={(event) => onVolumeChange(Number(event.target.value))} />
        <output>{volume}%</output>
      </label>
      {blockedReason && <p className="soundboard-note" role="status">{blockedReason}</p>}
      {sounds.length === 0
        ? <p className="soundboard-note">Nenhum efeito por aqui ainda. O dono pode importá-los em Importar modelo do Discord.</p>
        : visible.length === 0
          ? <p className="soundboard-note">Nenhum efeito com esse nome.</p>
          : <div className="soundboard-grid">
            {visible.map((sound) => (
              <button key={sound.id} type="button" disabled={Boolean(blockedReason)} title={sound.name} onClick={() => onPlay(sound.id)}>
                <SoundEmoji sound={sound} /><span>{sound.name}</span>
              </button>
            ))}
          </div>}
    </section>
  );
}

/** Owner step of the Discord importer: preview a server's soundboard, then bring it to KCord. */
export function SoundboardImport({ guildId }: { guildId: string }) {
  const [preview, setPreview] = useState<SoundboardSound[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function request<T>(action: "preview" | "apply", body: Record<string, string>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/discord/soundboard/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ guildId, ...body }),
      });
      const result = await response.json() as T & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Não foi possível consultar os efeitos sonoros.");
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível consultar os efeitos sonoros.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  const showPreview = async () => {
    setPreview(null);
    const result = await request<{ sounds: SoundboardSound[] }>("preview", {});
    if (result) setPreview(result.sounds);
  };

  const apply = async () => {
    const result = await request<{ imported: number; failed: string[] }>("apply", { confirmation: "IMPORTAR EFEITOS" });
    if (!result) return;
    setPreview(null);
    setMessage(`${result.imported} efeitos importados.${result.failed.length ? ` Não foi possível baixar: ${result.failed.join(", ")}.` : ""}`);
  };

  return (
    <>
      <button type="button" className="apply-members" onClick={() => void showPreview()} disabled={busy}>
        {busy && !preview ? "Consultando…" : "Ver efeitos sonoros"}
      </button>
      {error && <p className="member-import-state error" role="alert">{error}</p>}
      {preview && (
        <div className="member-preview">
          <ul className="soundboard-preview">
            {preview.map((sound) => <li key={sound.id}><SoundEmoji sound={sound} /><strong>{sound.name}</strong></li>)}
          </ul>
          <p className="soundboard-note">A importação substitui os efeitos que o KCord já tem.</p>
          <button type="button" className="apply-members" onClick={() => void apply()} disabled={busy}>
            {busy ? "Importando…" : `Importar ${preview.length} efeitos`}
          </button>
        </div>
      )}
      {message && <p className="member-import-success">{message}</p>}
    </>
  );
}
