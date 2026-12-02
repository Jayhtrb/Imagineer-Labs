import { isProviderId, PROVIDER_IDS } from "@imagineer/providers/catalog";
import { z } from "zod";

export const providerSchema = z.enum(PROVIDER_IDS);

export const apiKeySchema = z
  .string()
  .trim()
  .min(8, "That API key looks too short.")
  .max(4096, "That API key is too long.")
  .refine((key) => !/\s/.test(key), "API keys cannot contain spaces.");

export const labelSchema = z
  .string()
  .trim()
  .min(1, "Give this connection a name.")
  .max(60, "Use 60 characters or fewer.");

export const createConnectionSchema = z
  .object({
    workspaceId: z.uuid(),
    provider: providerSchema,
    label: labelSchema,
    apiKey: apiKeySchema,
    baseUrl: z
      .string()
      .trim()
      .max(500)
      .optional()
      .transform((v) => v || undefined),
  })
  .refine((v) => v.provider !== "openai_compatible" || Boolean(v.baseUrl), {
    message: "Enter the endpoint's base URL.",
    path: ["baseUrl"],
  });

export const replaceKeySchema = z.object({
  credentialId: z.uuid(),
  apiKey: apiKeySchema,
});

export const credentialIdSchema = z.object({ credentialId: z.uuid() });

export const budgetSchema = z.object({
  workspaceId: z.uuid(),
  monthlyBudgetUsd: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0 && v <= 1_000_000_000), {
      message: "Enter a budget between 0 and 1,000,000,000, or leave it empty.",
    }),
  alertThresholdPct: z.coerce.number().int().min(1).max(100),
});

export const usageEventSchema = z.object({
  workspaceId: z.uuid(),
  credentialId: z.uuid().nullable(),
  provider: providerSchema,
  model: z.string().max(200).nullable(),
  operation: z.string().regex(/^[a-z][a-z0-9_.]{1,47}$/),
  succeeded: z.boolean(),
  inputTokens: z.number().int().min(0).default(0),
  outputTokens: z.number().int().min(0).default(0),
  latencyMs: z.number().int().min(0).nullable().default(null),
  /**
   * Unit of inputTokens/outputTokens: LLM tokens, characters for text-to-speech,
   * or images (count in outputTokens) for image generation.
   */
  unit: z.enum(["tokens", "characters", "seconds", "images"]).default("tokens"),
  /** The provider's request id, when it returned one (support/audit). */
  providerRequestId: z.string().max(200).optional(),
});

export type UsageEventInput = z.input<typeof usageEventSchema>;

export { isProviderId };
