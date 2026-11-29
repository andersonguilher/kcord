// The "voice activity" input mode: an AudioWorklet that only lets the microphone
// through while it is louder than the member's sensitivity setting. It runs on the
// audio thread, so it keeps working while the window is minimised or in the
// background, and all the processing stays on the member's device.

export type VoiceGateSettings = {
  /** The 0-100 slider: higher opens the microphone for quieter sounds. */
  sensitivity: number;
  /** False lets everything through (push-to-talk) while still detecting speech. */
  gating: boolean;
};

export type VoiceGate = {
  node: AudioWorkletNode;
  configure: (settings: VoiceGateSettings) => void;
  /** Calls `listener` with the current state and again on every change. */
  subscribe: (listener: (open: boolean) => void) => () => void;
  stop: () => void;
};

/** The RMS level that opens the gate: -25 dBFS at sensitivity 0, -60 dBFS at 100. */
export function voiceGateThreshold(sensitivity: number) {
  const clamped = Math.min(100, Math.max(0, sensitivity));
  return 10 ** ((-25 - clamped * 0.35) / 20);
}

// Opens at the threshold and stays open down to half of it, for 300 ms after the
// last sound, so quiet syllables and short pauses are not cut. The audio is
// delayed by 20 ms so the start of a word is already inside the open gate.
export const voiceGateWorkletSource = `
class KcordVoiceGate extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.threshold = options.processorOptions.threshold;
    this.gating = options.processorOptions.gating;
    this.delay = new Float32Array(Math.round(sampleRate * 0.02));
    this.index = 0;
    this.power = 0;
    this.holdLeft = 0;
    this.gain = 0;
    this.open = false;
    this.stopped = false;
    this.port.onmessage = (event) => {
      if (event.data.stop) {
        this.stopped = true;
        return;
      }
      this.threshold = event.data.threshold;
      this.gating = event.data.gating;
    };
  }
  process(inputs, outputs) {
    if (this.stopped) return false;
    const input = inputs[0][0];
    const output = outputs[0][0];
    const frames = output.length;
    let sum = 0;
    if (input) for (let i = 0; i < frames; i += 1) sum += input[i] * input[i];
    // Level averaged over about 10 ms, longer than one pitch period of a voice.
    const keep = Math.exp(-frames / (sampleRate * 0.01));
    this.power = keep * this.power + (1 - keep) * (sum / frames);
    const level = Math.sqrt(this.power);
    if (level >= (this.open ? this.threshold / 2 : this.threshold)) this.holdLeft = Math.round(sampleRate * 0.3);
    else this.holdLeft = Math.max(0, this.holdLeft - frames);
    const open = this.holdLeft > 0;
    if (open !== this.open) {
      this.open = open;
      this.port.postMessage(open);
    }
    const target = open || !this.gating ? 1 : 0;
    // Fades in over 5 ms and out over 80 ms, so the gate does not click.
    const step = 1 / (sampleRate * (target ? 0.005 : 0.08));
    for (let i = 0; i < frames; i += 1) {
      this.gain = target ? Math.min(1, this.gain + step) : Math.max(0, this.gain - step);
      output[i] = this.delay[this.index] * this.gain;
      this.delay[this.index] = input ? input[i] : 0;
      this.index = (this.index + 1) % this.delay.length;
    }
    return true;
  }
}
registerProcessor("kcord-voice-gate", KcordVoiceGate);
`;

const processorSettings = ({ sensitivity, gating }: VoiceGateSettings) => ({ threshold: voiceGateThreshold(sensitivity), gating });

/**
 * Resolves with null where the browser cannot run the gate, so the caller sends
 * the microphone ungated instead of leaving the member silent.
 */
export async function createVoiceGate(context: AudioContext, settings: VoiceGateSettings): Promise<VoiceGate | null> {
  if (!context.audioWorklet) return null;
  const moduleUrl = URL.createObjectURL(new Blob([voiceGateWorkletSource], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(moduleUrl);
    const node = new AudioWorkletNode(context, "kcord-voice-gate", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
      processorOptions: processorSettings(settings),
    });
    let open = false;
    const listeners = new Set<(open: boolean) => void>();
    node.port.onmessage = (event: MessageEvent<boolean>) => {
      open = event.data;
      for (const listener of listeners) listener(open);
    };
    return {
      node,
      configure: (next) => node.port.postMessage(processorSettings(next)),
      subscribe: (listener) => {
        listeners.add(listener);
        listener(open);
        return () => { listeners.delete(listener); };
      },
      stop: () => {
        listeners.clear();
        node.port.postMessage({ stop: true });
        node.disconnect();
      },
    };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
}
