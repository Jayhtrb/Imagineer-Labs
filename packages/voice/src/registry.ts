import type { ProviderId } from "@imagineer/providers/catalog";
import { ElevenLabsVoiceProvider } from "./providers/elevenlabs";
import { MockVoiceProvider } from "./providers/mock";
import { OpenAISpeechProvider } from "./providers/openai-speech";
import { SarvamVoiceProvider } from "./providers/sarvam";
import type { VoiceProvider } from "./types";

const elevenlabs = new ElevenLabsVoiceProvider();
const openai = new OpenAISpeechProvider("openai");
const compatible = new OpenAISpeechProvider("compatible");
const sarvam = new SarvamVoiceProvider();
const mock = new MockVoiceProvider();

/**
 * The voice provider for an API Hub connection, or the mock provider when
 * `connectionProvider` is null. To add a provider: implement `VoiceProvider`
 * and map its API Hub provider id here — the editor and renderer are unaffected.
 */
export function getVoiceProvider(connectionProvider: ProviderId | null): VoiceProvider | null {
  switch (connectionProvider) {
    case null:
      return mock;
    case "elevenlabs":
      return elevenlabs;
    case "openai":
      return openai;
    case "openai_compatible":
      return compatible;
    case "sarvam":
      return sarvam;
    default:
      return null;
  }
}

export const VOICE_PROVIDERS: readonly VoiceProvider[] = [
  elevenlabs,
  openai,
  compatible,
  sarvam,
  mock,
];
