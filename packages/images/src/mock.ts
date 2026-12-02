import { capabilitiesFor } from "./capabilities";
import { ImageGenerationError } from "./errors";
import { encodePng } from "./png";
import type {
  ImageGenerationResult,
  ImageProvider,
  ImageRequestContext,
  NormalizedImageRequest,
} from "./types";

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Offline image provider: deterministic gradient PNGs derived from the prompt
 * and seed. Lets the whole lifecycle (generation → validation → storage →
 * review) run without keys, and can simulate provider failures for tests.
 */
export class MockImageProvider implements ImageProvider {
  readonly id = "mock" as const;
  readonly label = "Offline image generator (mock)";
  readonly apiProvider = null;
  readonly live = true;

  constructor(
    private readonly options: {
      /** Throw this error instead of generating. */
      failWith?: ImageGenerationError;
      /** Return fewer images than requested. */
      returnCount?: number;
      /** Replace image bytes (e.g. to simulate a malicious or broken response). */
      corrupt?: (index: number) => { data: Uint8Array; declaredMimeType: string | null };
    } = {},
  ) {}

  isImageModel(modelId: string) {
    return modelId.startsWith("mock-image-");
  }

  capabilities(modelId: string) {
    return capabilitiesFor("mock", modelId);
  }

  async generate(
    _ctx: ImageRequestContext,
    request: NormalizedImageRequest,
  ): Promise<ImageGenerationResult> {
    if (this.options.failWith) throw this.options.failWith;
    const count = Math.min(request.candidates, this.options.returnCount ?? request.candidates);
    const { width, height } = request.size;
    const images = Array.from({ length: count }, (_, index) => {
      const corrupt = this.options.corrupt?.(index);
      if (corrupt) return { data: corrupt.data, declaredMimeType: corrupt.declaredMimeType };
      const seed = hash(`${request.prompt}|${request.seed ?? 0}|${index}`);
      const a = [seed & 0xff, (seed >> 8) & 0xff, (seed >> 16) & 0xff];
      const b = [255 - a[0]!, (a[1]! + 96) & 0xff, (a[2]! + 160) & 0xff];
      const data = encodePng(width, height, (x, y) => {
        const t = (x / width + y / height) / 2;
        return [0, 1, 2].map((i) => Math.round(a[i]! * (1 - t) + b[i]! * t)) as [
          number,
          number,
          number,
        ];
      });
      return { data, declaredMimeType: "image/png", seed: request.seed ?? undefined };
    });
    return {
      provider: "mock",
      model: request.model,
      images,
      requested: request.candidates,
      usage: { images: images.length },
      metadata: {
        requestId: `mock-${hash(request.prompt).toString(16)}`,
        createdAt: new Date().toISOString(),
      },
      licence: null,
    };
  }
}
