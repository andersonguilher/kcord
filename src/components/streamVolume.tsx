import { isAppleMobile } from "../lib/device";
import { CallIcon } from "./common";

/**
 * Mute button of a watched screen share, with a volume slider that opens above it
 * on hover or keyboard focus. iPhone and iPad ignore an element's volume, so they
 * only get the button.
 */
export function StreamVolumeControl({ name, volume, muted, onVolumeChange, onToggleMute }: {
  name: string;
  volume: number;
  muted: boolean;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
}) {
  const audible = muted ? 0 : volume;
  const silent = audible === 0;
  return (
    <div className="stream-volume">
      <button type="button" className={silent ? "danger" : ""} title={silent ? "Ativar o som da transmissão" : "Silenciar a transmissão"} aria-label={silent ? `Ativar o som da transmissão de ${name}` : `Silenciar a transmissão de ${name}`} onClick={onToggleMute}><CallIcon kind={silent ? "speaker-off" : "speaker"} /></button>
      {!isAppleMobile() && (
        <div className="stream-volume-popover">
          <div className="stream-volume-panel">
            <input type="range" min="0" max="100" step="1" value={audible} aria-label={`Volume da transmissão de ${name}`} onChange={(event) => onVolumeChange(Number(event.target.value))} />
            <output>{audible}%</output>
          </div>
        </div>
      )}
    </div>
  );
}
