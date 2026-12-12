// Collects a member's speech, with their consent, for the SkyHub neural voice
// project: only the moments they are actually heard in the call, joined into one
// WAV. The audio is the same signal peers receive (after gain, filter and gate).

import { VOICE_SAMPLE_MAX_RATE } from "../../shared/voice-sample";

/** Silence placed between two joined phrases, so they do not run into each other. */
const GAP_SECONDS = 0.25;
/** Fade at each phrase edge, so a cut never clicks. */
const FADE_SECONDS = 0.01;
/**
 * Speech that goes on this long is handed over in parts. With constant background
 * sound the voice gate may never close, and the phrase would otherwise only count
 * (and be kept on the device) when the member left the call.
 */
const PART_SECONDS = 5;
/** The end of a part is searched for its quietest moment, so a cut falls between words. */
const CUT_SEARCH_SECONDS = 2;
const CUT_WINDOW_SECONDS = 0.05;

// Keeps the last 300 ms while idle, so a phrase starts before speech was detected,
// and posts audio in ~100 ms blocks while capturing.
export const voiceSampleWorkletSource = `
class KcordVoiceSample extends AudioWorkletProcessor {
  constructor() {
    super();
    this.preroll = new Float32Array(Math.round(sampleRate * 0.3));
    this.prerollIndex = 0;
    this.prerollFilled = 0;
    this.block = new Float32Array(Math.round(sampleRate * 0.1));
    this.blockLength = 0;
    this.capturing = false;
    this.stopped = false;
    this.port.onmessage = (event) => {
      if (event.data.stop) {
        this.stopped = true;
        return;
      }
      const capturing = Boolean(event.data.capturing);
      if (capturing === this.capturing) return;
      this.capturing = capturing;
      if (capturing) {
        const length = this.prerollFilled;
        const start = (this.prerollIndex - length + this.preroll.length) % this.preroll.length;
        const head = new Float32Array(length);
        for (let i = 0; i < length; i += 1) head[i] = this.preroll[(start + i) % this.preroll.length];
        this.port.postMessage({ start: true, samples: head }, [head.buffer]);
      } else {
        this.flush();
        this.port.postMessage({ end: true });
        this.prerollFilled = 0;
      }
    };
  }
  flush() {
    if (this.blockLength === 0) return;
    const samples = this.block.slice(0, this.blockLength);
    this.blockLength = 0;
    this.port.postMessage({ samples }, [samples.buffer]);
  }
  process(inputs, outputs) {
    if (this.stopped) return false;
    const input = inputs[0][0];
    const output = outputs[0] && outputs[0][0];
    if (output) output.fill(0);
    if (!input) return true;
    for (let i = 0; i < input.length; i += 1) {
      if (this.capturing) {
        this.block[this.blockLength] = input[i];
        this.blockLength += 1;
        if (this.blockLength === this.block.length) this.flush();
      } else {
        this.preroll[this.prerollIndex] = input[i];
        this.prerollIndex = (this.prerollIndex + 1) % this.preroll.length;
        this.prerollFilled = Math.min(this.preroll.length, this.prerollFilled + 1);
      }
    }
    return true;
  }
}
registerProcessor("kcord-voice-sample", KcordVoiceSample);
`;

export type VoiceSampleRecorder = {
  sampleRate: number;
  setCapturing: (capturing: boolean) => void;
  stop: () => void;
};

/**
 * Records `stream` in its own audio context. `onPhrase` receives each finished
 * phrase (from the moment capturing turned on until it turned off), long ones in
 * parts of about five seconds. Resolves to null where the browser has no AudioWorklet.
 */
export async function createVoiceSampleRecorder(stream: MediaStream, onPhrase: (samples: Float32Array) => void): Promise<VoiceSampleRecorder | null> {
  // Devices may run at 96 or 192 kHz; the server keeps at most 48 kHz, so the
  // context is asked for that rate and the browser converts the microphone to it.
  let context: AudioContext;
  try {
    context = new AudioContext({ sampleRate: VOICE_SAMPLE_MAX_RATE });
  } catch {
    context = new AudioContext();
  }
  let recorder = await attachRecorder(context, stream, onPhrase);
  if (recorder === "retry") {
    // This browser cannot convert the microphone between rates: record at the
    // device's rate and bring the phrases down to 48 kHz here.
    recorder = await attachRecorder(new AudioContext(), stream, onPhrase);
  }
  return recorder === "retry" ? null : recorder;
}

async function attachRecorder(context: AudioContext, stream: MediaStream, onPhrase: (samples: Float32Array) => void): Promise<VoiceSampleRecorder | null | "retry"> {
  if (!context.audioWorklet) {
    void context.close();
    return null;
  }
  const sampleRate = Math.min(context.sampleRate, VOICE_SAMPLE_MAX_RATE);
  const moduleUrl = URL.createObjectURL(new Blob([voiceSampleWorkletSource], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(moduleUrl);
    let source: MediaStreamAudioSourceNode;
    try {
      source = context.createMediaStreamSource(stream);
    } catch (error) {
      if (context.sampleRate !== VOICE_SAMPLE_MAX_RATE) throw error;
      void context.close();
      return "retry";
    }
    const node = new AudioWorkletNode(context, "kcord-voice-sample", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
    });
    // The worklet writes silence; it is routed out only so every browser keeps running it.
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(context.destination);
    // Not awaited: without a gesture the promise may stay pending, and the recorder must still exist.
    if (context.state === "suspended") void context.resume().catch(() => undefined);

    let phrase: Float32Array[] = [];
    let phraseLength = 0;
    const deliver = (samples: Float32Array) => {
      const converted = downsampleVoice(samples, context.sampleRate, sampleRate);
      if (converted.length > 0) onPhrase(converted);
    };
    node.port.onmessage = (event: MessageEvent<{ start?: boolean; end?: boolean; samples?: Float32Array }>) => {
      if (event.data.start) {
        phrase = [];
        phraseLength = 0;
      }
      if (event.data.samples) {
        phrase.push(event.data.samples);
        phraseLength += event.data.samples.length;
      }
      if (event.data.end) {
        const joined = joinSamples(phrase);
        phrase = [];
        phraseLength = 0;
        deliver(joined);
      } else if (phraseLength >= PART_SECONDS * context.sampleRate) {
        const joined = joinSamples(phrase);
        const cut = quietestCut(joined, context.sampleRate);
        const rest = joined.slice(cut);
        phrase = [rest];
        phraseLength = rest.length;
        deliver(joined.slice(0, cut));
      }
    };
    let capturing = false;
    return {
      sampleRate,
      setCapturing: (next) => {
        if (next === capturing) return;
        capturing = next;
        if (next && context.state === "suspended") void context.resume().catch(() => undefined);
        node.port.postMessage({ capturing: next });
      },
      stop: () => {
        // A phrase in progress is kept, so leaving the call mid-sentence loses nothing.
        if (capturing) node.port.postMessage({ capturing: false });
        capturing = false;
        window.setTimeout(() => {
          node.port.postMessage({ stop: true });
          source.disconnect();
          node.disconnect();
          void context.close();
        }, 200);
      },
    };
  } catch {
    void context.close();
    return null;
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
}

/** Where to cut ongoing speech: the middle of the quietest moment near its end. */
export function quietestCut(samples: Float32Array, sampleRate: number): number {
  const size = Math.round(sampleRate * CUT_WINDOW_SECONDS);
  let cut = samples.length;
  let quietest = Number.POSITIVE_INFINITY;
  for (let start = Math.max(0, samples.length - Math.round(sampleRate * CUT_SEARCH_SECONDS)); start + size <= samples.length; start += size) {
    let energy = 0;
    for (let i = start; i < start + size; i += 1) energy += samples[i] * samples[i];
    // On a tie the later moment wins, so steady sound is handed over whole.
    if (energy <= quietest) {
      quietest = energy;
      cut = start + Math.floor(size / 2);
    }
  }
  return cut;
}

/**
 * Brings `samples` from rate `from` down to `to`, averaging the input each output
 * sample covers (which also removes what the lower rate cannot carry). Never raises the rate.
 */
export function downsampleVoice(samples: Float32Array, from: number, to: number): Float32Array {
  if (from <= to) return samples;
  const ratio = from / to;
  const output = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < output.length; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += samples[j];
    output[i] = end > start ? sum / (end - start) : 0;
  }
  return output;
}

function joinSamples(parts: Float32Array[]) {
  const joined = new Float32Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** Phrases joined with short pauses and faded edges, as 16-bit mono PCM WAV. */
export function encodeVoiceSampleWav(phrases: Float32Array[], sampleRate: number): Blob {
  const gap = Math.round(sampleRate * GAP_SECONDS);
  const fade = Math.round(sampleRate * FADE_SECONDS);
  const frames = phrases.reduce((total, phrase) => total + phrase.length, 0) + gap * Math.max(0, phrases.length - 1);
  const buffer = new ArrayBuffer(44 + frames * 2);
  const view = new DataView(buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i += 1) view.setUint8(offset + i, tag.charCodeAt(i));
  };
  writeTag(0, "RIFF");
  view.setUint32(4, 36 + frames * 2, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, "data");
  view.setUint32(40, frames * 2, true);
  let offset = 44;
  phrases.forEach((phrase, index) => {
    if (index > 0) offset += gap * 2;
    const edge = Math.min(fade, Math.floor(phrase.length / 2));
    for (let i = 0; i < phrase.length; i += 1) {
      const envelope = edge > 0 ? Math.min(1, i / edge, (phrase.length - 1 - i) / edge) : 1;
      const value = Math.max(-1, Math.min(1, phrase[i] * envelope));
      view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true);
      offset += 2;
    }
  });
  return new Blob([buffer], { type: "audio/wav" });
}
