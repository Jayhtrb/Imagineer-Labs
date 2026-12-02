import { z } from "zod";

/** Accepted reference-video formats (mirrors the storage bucket's allow list). */
export const REFERENCE_MIME_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
] as const;

export const MAX_REFERENCE_BYTES = 1024 * 1024 * 1024; // 1 GB

export const createReferenceUploadSchema = z.object({
  name: z.string().trim().min(1, "Name the reference video.").max(160),
  description: z.string().trim().max(2000).optional(),
  mimeType: z.enum(REFERENCE_MIME_TYPES, { message: "Unsupported video format." }),
  sizeBytes: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_REFERENCE_BYTES, "The file must be 1 GB or less."),
  projectId: z.uuid().optional(),
});
