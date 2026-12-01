import type { SynthAsset } from "./schema";

/**
 * Deterministic procedural audio. The same function runs in the browser
 * (preview via a Blob URL) and on render workers (fed to ffmpeg), so no audio
 * files need to be stored for code-generated soundtracks.
 */

export const DEFAULT_SAMPLE_RATE = 44_100;

export function midiToFrequency(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function oscillator(waveform: SynthAsset["waveform"], phase: number): number {
  const x = phase - Math.floor(phase); // 0..1
  switch (waveform) {
    case "sine":
      return Math.sin(2 * Math.PI * x);
    case "square":
      return x < 0.5 ? 1 : -1;
    case "sawtooth":
      return 2 * x - 1;
    case "triangle":
    default:
      return 4 * Math.abs(x - 0.5) - 1;
  }
}

/** Renders a synth asset to mono float samples in [-1, 1]. */
export function synthesize(asset: SynthAsset, sampleRate = DEFAULT_SAMPLE_RATE): Float32Array {
  const length = Math.ceil(asset.durationSeconds * sampleRate);
  const out = new Float32Array(length);

  for (const note of asset.notes) {
    const freq = midiToFrequency(note.midi);
    const start = Math.floor(note.time * sampleRate);
    const holdEnd = Math.floor((note.time + note.duration) * sampleRate);
    const releaseSamples = Math.max(1, Math.floor(asset.release * sampleRate));
    const attackSamples = Math.max(1, Math.floor(asset.attack * sampleRate));
    const end = Math.min(length, holdEnd + releaseSamples);

    for (let i = Math.max(0, start); i < end; i++) {
      const n = i - start;
      let env = n < attackSamples ? n / attackSamples : 1;
      if (i >= holdEnd) env *= 1 - (i - holdEnd) / releaseSamples;
      const phase = (n * freq) / sampleRate;
      // Slight detuned second voice for warmth.
      const sample =
        0.7 * oscillator(asset.waveform, phase) + 0.3 * oscillator(asset.waveform, phase * 1.003);
      out[i]! += sample * env * note.velocity * asset.gain;
    }
  }

  // Gentle one-pole low-pass and soft clipping.
  let prev = 0;
  const alpha = 0.35;
  for (let i = 0; i < length; i++) {
    prev = prev + alpha * (out[i]! - prev);
    out[i] = Math.tanh(prev * 1.2);
  }
  return out;
}

/** Encodes mono float samples as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate = DEFAULT_SAMPLE_RATE): Uint8Array {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

export function synthesizeWav(asset: SynthAsset, sampleRate = DEFAULT_SAMPLE_RATE): Uint8Array {
  return encodeWav(synthesize(asset, sampleRate), sampleRate);
}
