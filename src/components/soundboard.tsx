import { type FormEvent, useEffect, useState } from "react";
import type { SoundboardSound } from "../../shared/protocol";
import { MAX_SOUND_BYTES, MAX_SOUND_SECONDS } from "../../shared/soundboard-limits";
import { useSoundFavorites } from "../hooks/useSoundFavorites";

export function SoundEmoji({ sound }: { sound: SoundboardSound }) {
  return sound.emojiUrl
    ? <img className="sound-emoji" src={sound.emojiUrl} alt="" referrerPolicy="no-referrer" />
    : <span className="sound-emoji" aria-hidden="true">{sound.emoji ?? "🔊"}</span>;
}

const searchable = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR");

async function soundSeconds(file: File) {
  const context = new AudioContext();
  try {
    return (await context.decodeAudioData(await file.arrayBuffer())).duration;
  } finally {
    void context.close();
  }
}

/** Owner form that adds an audio file from this computer to the soundboard. */
function SoundUpload({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const chooseFile = (chosen: File | null) => {
    setFile(chosen);
    setError("");
    if (chosen && !name.trim()) setName(chosen.name.replace(/\.[^.]+$/, "").slice(0, 32));
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || !name.trim()) return setError("Escolha um arquivo e dê um nome ao efeito.");
    if (file.size > MAX_SOUND_BYTES) return setError("O efeito excede o limite de 1 MB.");
    setBusy(true);
    setError("");
    try {
      const seconds = await soundSeconds(file).catch(() => null);
      if (seconds === null) throw new Error("Não foi possível ler esse áudio. Use MP3, OGG ou WAV.");
      if (seconds > MAX_SOUND_SECONDS + 0.5) throw new Error(`O efeito pode ter no máximo ${MAX_SOUND_SECONDS} segundos.`);
      const body = new FormData();
      body.append("name", name.trim());
      body.append("emoji", emoji.trim());
      body.append("file", file);
      const response = await fetch("/api/soundboard/sounds", { method: "POST", body });
      // Only 201 means it was saved: a server without this route answers 200 with the app page.
      if (response.status !== 201) {
        const result = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(result.error ?? "Não foi possível enviar o efeito.");
      }
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível enviar o efeito.");
      setBusy(false);
    }
  };

  return (
    <form className="soundboard-upload" onSubmit={(event) => void send(event)}>
      <input type="file" accept=".mp3,.ogg,.wav,audio/mpeg,audio/ogg,audio/wav" aria-label="Arquivo de áudio" onChange={(event) => chooseFile(event.target.files?.[0] ?? null)} />
      <div>
        <input type="text" value={name} maxLength={32} placeholder="Nome do efeito" aria-label="Nome do efeito" onChange={(event) => setName(event.target.value)} />
        <input type="text" value={emoji} maxLength={16} placeholder="Emoji" aria-label="Emoji do efeito (opcional)" onChange={(event) => setEmoji(event.target.value)} />
      </div>
      <p className="soundboard-note">MP3, OGG ou WAV, até 1 MB e {MAX_SOUND_SECONDS} segundos.</p>
      {error && <p className="soundboard-note error" role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? "Enviando…" : "Enviar efeito"}</button>
    </form>
  );
}

/** The effects of the community, opened from the call controls. */
export function SoundboardPanel({ sounds, volume, blockedReason, canManage, onVolumeChange, onPlay, onClose }: {
  sounds: SoundboardSound[];
  volume: number;
  /** Why this member cannot play effects right now; empty when they can. */
  blockedReason: string;
  /** Whether this member may upload and delete effects. */
  canManage: boolean;
  onVolumeChange: (volume: number) => void;
  onPlay: (soundId: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const { favorites, toggleFavorite } = useSoundFavorites();
  const [adding, setAdding] = useState(false);
  const [removalError, setRemovalError] = useState("");
  const query = searchable(search.trim());
  const matching = query ? sounds.filter((sound) => searchable(sound.name).includes(query)) : sounds;
  // Starred effects come first; each group keeps the community's order.
  const visible = [...matching.filter((sound) => favorites.includes(sound.id)), ...matching.filter((sound) => !favorites.includes(sound.id))];

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const remove = async (sound: SoundboardSound) => {
    if (!window.confirm(`Apagar o efeito "${sound.name}"?`)) return;
    setRemovalError("");
    const response = await fetch(`/api/soundboard/sounds/${encodeURIComponent(sound.id)}`, { method: "DELETE" }).catch(() => null);
    if (response?.status !== 204) setRemovalError("Não foi possível apagar o efeito.");
  };
  const playButton = (sound: SoundboardSound) => (
    <button type="button" disabled={Boolean(blockedReason)} title={sound.name} onClick={() => onPlay(sound.id)}>
      <SoundEmoji sound={sound} /><span>{sound.name}</span>
    </button>
  );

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
      {canManage && <button type="button" className="soundboard-add" aria-expanded={adding} onClick={() => setAdding((current) => !current)}>{adding ? "Cancelar" : "+ Adicionar efeito"}</button>}
      {canManage && adding && <SoundUpload onDone={() => setAdding(false)} />}
      {removalError && <p className="soundboard-note error" role="alert">{removalError}</p>}
      {blockedReason && <p className="soundboard-note" role="status">{blockedReason}</p>}
      {sounds.length === 0
        ? <p className="soundboard-note">Nenhum efeito por aqui ainda. O dono pode enviá-los por aqui ou importá-los em Importar modelo do Discord.</p>
        : visible.length === 0
          ? <p className="soundboard-note">Nenhum efeito com esse nome.</p>
          : <div className="soundboard-grid">
            {visible.map((sound) => {
              const favorite = favorites.includes(sound.id);
              return (
                <div key={sound.id} className="sound-item">
                  {playButton(sound)}
                  <button type="button" className={`sound-favorite ${favorite ? "active" : ""}`} title={favorite ? "Tirar dos favoritos" : "Favoritar"} aria-label={`Favorito: ${sound.name}`} aria-pressed={favorite} onClick={() => toggleFavorite(sound.id)}>{favorite ? "★" : "☆"}</button>
                  {canManage && sound.custom && <button type="button" className="sound-delete" title="Apagar efeito" aria-label={`Apagar o efeito ${sound.name}`} onClick={() => void remove(sound)}>×</button>}
                </div>
              );
            })}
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
          <p className="soundboard-note">A importação substitui os efeitos vindos do Discord. Os enviados do computador continuam.</p>
          <button type="button" className="apply-members" onClick={() => void apply()} disabled={busy}>
            {busy ? "Importando…" : `Importar ${preview.length} efeitos`}
          </button>
        </div>
      )}
      {message && <p className="member-import-success">{message}</p>}
    </>
  );
}
