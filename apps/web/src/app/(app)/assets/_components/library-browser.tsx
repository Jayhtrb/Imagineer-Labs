"use client";

import { ArrowUpRight, Search, Upload } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClassName } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import type { LibraryItem } from "@/lib/visual-assets/studio";
import { AssetImage, formatBytes, StatusBadge } from "./studio-ui";
import { UploadForm } from "./studio-workspace";

type Sort = "newest" | "oldest" | "name" | "largest";

/** Workspace asset library: generated and uploaded images, with provenance. */
export function LibraryBrowser({
  items,
  projects,
  canEdit,
}: {
  items: LibraryItem[];
  projects: { id: string; name: string }[];
  canEdit: boolean;
}) {
  const [query, setQuery] = useState("");
  const [origin, setOrigin] = useState<"all" | "generated" | "upload">("all");
  const [project, setProject] = useState("all");
  const [usableOnly, setUsableOnly] = useState(false);
  const [sort, setSort] = useState<Sort>("newest");
  const [viewing, setViewing] = useState<LibraryItem | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProject, setUploadProject] = useState("");

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter(
      (i) =>
        (origin === "all" || i.origin === origin) &&
        (project === "all" || i.projectId === project) &&
        (!usableOnly || i.usable) &&
        (!q ||
          i.name.toLowerCase().includes(q) ||
          (i.candidate?.prompt ?? "").toLowerCase().includes(q) ||
          (i.candidate?.model ?? "").toLowerCase().includes(q)),
    );
    const sorted = [...list];
    if (sort === "oldest") sorted.reverse();
    if (sort === "name") sorted.sort((a, b) => label(a).localeCompare(label(b)));
    if (sort === "largest") sorted.sort((a, b) => b.image.byteSize - a.image.byteSize);
    return sorted;
  }, [items, origin, project, usableOnly, query, sort]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3 shadow-card">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Label htmlFor="lib-search">Search</Label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-subtle"
              aria-hidden="true"
            />
            <Input
              id="lib-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, prompt or model"
              className="pl-9"
            />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="lib-origin">Collection</Label>
          <Select
            id="lib-origin"
            value={origin}
            onChange={(e) => setOrigin(e.target.value as typeof origin)}
          >
            <option value="all">Generated & uploaded</option>
            <option value="generated">Generated</option>
            <option value="upload">Uploaded</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="lib-project">Project</Label>
          <Select id="lib-project" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="all">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="lib-sort">Sort</Label>
          <Select id="lib-sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Name</option>
            <option value="largest">Largest file</option>
          </Select>
        </div>
        <label className="flex h-10 items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={usableOnly}
            onChange={(e) => setUsableOnly(e.target.checked)}
            className="h-4 w-4 accent-orange-500"
          />
          Approved only
        </label>
        {canEdit && (
          <Button variant="secondary" onClick={() => setUploading(true)}>
            <Upload className="h-4 w-4" aria-hidden="true" />
            Upload
          </Button>
        )}
      </div>

      <p className="text-xs text-subtle">
        {visible.length} of {items.length} image{items.length === 1 ? "" : "s"}. Candidates that are
        still in review, rejected or archived live in each project&apos;s Visual Asset Studio.
      </p>

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border-strong p-10 text-center text-sm text-muted">
          No images match these filters.
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => setViewing(item)}
                className="group flex w-full flex-col gap-2 rounded-lg border border-border bg-surface-raised p-2 text-left transition-colors hover:border-border-strong focus-visible:ring-2 focus-visible:ring-orange-500/60 focus-visible:outline-none"
              >
                <AssetImage
                  image={item.image}
                  alt={label(item)}
                  className="aspect-video w-full rounded-md"
                />
                <span className="flex items-center gap-1.5 text-xs">
                  {item.candidate ? (
                    <StatusBadge status={item.candidate.status} />
                  ) : (
                    <Badge tone="neutral">Uploaded</Badge>
                  )}
                  <span className="truncate text-muted">{item.projectName ?? "No project"}</span>
                </span>
                <span className="line-clamp-2 text-sm text-foreground">{label(item)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={!!viewing}
        onClose={() => setViewing(null)}
        title={viewing ? (viewing.origin === "upload" ? viewing.name : "Generated image") : ""}
        description={viewing?.projectName ?? undefined}
        className="max-w-4xl"
      >
        {viewing && (
          <div className="flex flex-col gap-4">
            <AssetImage
              image={viewing.image}
              alt={label(viewing)}
              fit="contain"
              className="max-h-[60vh] w-full rounded-lg border border-border"
            />
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              {viewing.candidate && (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-subtle">Prompt</dt>
                  <dd>{viewing.candidate.prompt}</dd>
                </div>
              )}
              {viewing.candidate?.proposedPrompt &&
                viewing.candidate.proposedPrompt !== viewing.candidate.prompt && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-subtle">AI-proposed prompt</dt>
                    <dd className="text-muted">{viewing.candidate.proposedPrompt}</dd>
                  </div>
                )}
              <div>
                <dt className="text-xs text-subtle">Source</dt>
                <dd>
                  {viewing.candidate
                    ? `${viewing.candidate.provider} · ${viewing.candidate.model}`
                    : "Uploaded by a member (metadata stripped)"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">File</dt>
                <dd>
                  {viewing.image.width}×{viewing.image.height} ·{" "}
                  {viewing.image.mimeType.replace("image/", "").toUpperCase()} ·{" "}
                  {formatBytes(viewing.image.byteSize)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Added</dt>
                <dd>{new Date(viewing.createdAt).toLocaleString()}</dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Usable in compositions</dt>
                <dd>{viewing.usable ? "Yes" : "Not until approved"}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-subtle">SHA-256 (verified in storage)</dt>
                <dd>
                  <code className="text-xs break-all text-muted">{viewing.image.sha256}</code>
                </dd>
              </div>
            </dl>
            {viewing.projectId && (
              <div className="flex justify-end border-t border-border pt-4">
                <Link
                  href={`/projects/${viewing.projectId}/studio${viewing.candidate?.sourceSceneId ? `#scene-${viewing.candidate.sourceSceneId}` : ""}`}
                  className={buttonClassName({ variant: "secondary" })}
                >
                  Open in Visual Asset Studio
                  <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={uploading}
        onClose={() => setUploading(false)}
        title="Upload an image"
        description="PNG, JPEG or WebP up to 20 MB. Location and camera metadata are removed; the stored file is verified before it's usable."
      >
        {uploading && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="upload-project">Project</Label>
              <Select
                id="upload-project"
                value={uploadProject}
                onChange={(e) => setUploadProject(e.target.value)}
              >
                <option value="">No project (workspace library)</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </div>
            <UploadForm
              key={uploadProject}
              projectId={uploadProject || undefined}
              onDone={() => setUploading(false)}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}

const label = (i: LibraryItem) => i.candidate?.prompt ?? i.name;
