import { voiceSettingsSchema } from "@imagineer/voice";
import { z } from "zod";

export const MOCK_CONNECTION_ID = "mock";

const connectionRef = z.union([z.literal(MOCK_CONNECTION_ID), z.uuid()]);
const language = z
  .string()
  .trim()
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/, "Use a language code like en or pt-BR.")
  .optional()
  .or(z.literal("").transform(() => undefined));

export const segmentInputSchema = z.object({
  projectId: z.uuid(),
  compositionId: z.uuid(),
  sceneId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .or(z.literal("").transform(() => undefined)),
  role: z.enum(["voiceover", "dialogue"]).default("voiceover"),
  speaker: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => v || undefined),
  connectionId: connectionRef,
  voiceId: z.string().trim().min(1, "Choose a voice.").max(200),
  voiceName: z.string().trim().max(200).optional(),
  modelId: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => v || undefined),
  language,
  script: z
    .string()
    .trim()
    .min(1, "Write the line to be spoken.")
    .max(5000, "Keep segments under 5,000 characters."),
  settings: voiceSettingsSchema.default({}),
});

export type SegmentInput = z.input<typeof segmentInputSchema>;

export const placeOptionsSchema = z.object({
  compositionId: z.uuid(),
  segmentId: z.uuid(),
  fitScene: z.boolean().default(true),
  subtitles: z.boolean().default(true),
});
