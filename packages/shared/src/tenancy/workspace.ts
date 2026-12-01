import { z } from "zod";

/** Matches the `workspaces_slug_format` check constraint in the database. */
export const WORKSPACE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;

export const workspaceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(WORKSPACE_SLUG_PATTERN, "Use 3–48 lowercase letters, numbers or hyphens.");

export const workspaceNameSchema = z.string().trim().min(2).max(80);

export const createWorkspaceSchema = z.object({
  name: workspaceNameSchema,
  slug: workspaceSlugSchema,
});

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

/** Derives a URL-safe workspace slug from a display name. */
export function slugifyWorkspaceName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  if (slug.length >= 3) return slug;
  return slug ? `${slug}-workspace` : "workspace";
}
