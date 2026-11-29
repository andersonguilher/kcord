// The "voice only" filter: DeepFilterNet3, a neural network that removes typing,
// clicks, fans and other non-voice sounds, also while the member speaks. It runs
// in an AudioWorklet on the member's device; nothing is processed on the server.

/** The model only works on 48 kHz audio. */
export const VOICE_FILTER_SAMPLE_RATE = 48_000;

export type VoiceFilterStatus = "off" | "loading" | "active" | "overloaded" | "unavailable";

const STATUS_DESCRIPTIONS: Record<VoiceFilterStatus, string> = {
  off: "Remove teclado, cliques e outros sons que não são voz.",
  loading: "Carregando o filtro… até lá o som passa sem filtro.",
  active: "Ativo: removendo sons que não são voz.",
  overloaded: "Desligado: este computador não acompanhou o filtro.",
  unavailable: "Não funcionou neste navegador. O som está passando sem filtro.",
};

export const voiceFilterDescription = (status: VoiceFilterStatus) => STATUS_DESCRIPTIONS[status];

// Stronger than the library defaults: up to 40 dB removed while speaking, 80 dB
// in pauses, and a lone keystroke does not count as speech.
const FILTER_SETTINGS = { speechAttenuationDb: 40, pauseAttenuationDb: 80, minSpeechFrames: 2 };

/**
 * Puts the filter between two nodes that are already connected. Audio goes
 * straight through while the model loads, and again if it cannot run, so the
 * member is never left silent. Returns a function that removes the filter.
 */
export function attachVoiceFilter(from: AudioNode, to: AudioNode, onStatus: (status: VoiceFilterStatus) => void) {
  const context = from.context;
  if (context.sampleRate !== VOICE_FILTER_SAMPLE_RATE || !context.audioWorklet) {
    onStatus("unavailable");
    return () => undefined;
  }
  let removed = false;
  let remove = () => undefined as void;
  const detach = () => {
    if (removed) return;
    removed = true;
    remove();
  };
  /** Goes back to the unfiltered audio and says why. */
  const giveUp = (status: VoiceFilterStatus) => {
    if (removed) return;
    detach();
    onStatus(status);
  };
  const load = async () => {
    // Loaded on demand: the library and its model are a download of their own.
    const { createDeepFilterNetAudioWorklet } = await import("@workadventure/noise-suppression/deepfilternet");
    if (removed) return;
    const filter = await createDeepFilterNetAudioWorklet(context, { ...FILTER_SETTINGS, onOverload: () => giveUp("overloaded") });
    if (removed) {
      filter.dispose();
      return;
    }
    remove = () => filter.dispose();
    await filter.ready;
    if (removed) return;
    filter.node.onprocessorerror = () => giveUp("unavailable");
    from.connect(filter.node);
    filter.node.connect(to);
    from.disconnect(to);
    remove = () => {
      from.connect(to);
      from.disconnect(filter.node);
      filter.dispose();
    };
    onStatus("active");
  };
  onStatus("loading");
  load().catch(() => giveUp("unavailable"));
  return detach;
}
