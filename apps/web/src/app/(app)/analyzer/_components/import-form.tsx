"use client";

import { Loader2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback, type FeedbackState } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { createReferenceUploadAction, finalizeReferenceUploadAction } from "../actions";

const ACCEPT = "video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv";

function guessMime(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "mp4":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
    case "webm":
      return "video/webm";
    case "mkv":
      return "video/x-matroska";
    default:
      return "";
  }
}

export function ImportForm({ projects }: { projects: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Upload className="h-4 w-4" aria-hidden="true" />
        Import reference video
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Import reference video"
        description="Upload a video to learn from it. The worker probes its structure, then you can run the creative analysis."
        className="max-w-xl"
      >
        {open && <ImportFields projects={projects} onCancel={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

function ImportFields({
  projects,
  onCancel,
}: {
  projects: { id: string; name: string }[];
  onCancel: () => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState>({});

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fileInput = form.elements.namedItem("file") as HTMLInputElement | null;
    const file = fileInput?.files?.[0];
    if (!file) {
      setFeedback({ error: "Choose a video file to import." });
      return;
    }
    const data = new FormData(form);
    data.set("sizeBytes", String(file.size));
    data.set("mimeType", file.type || guessMime(file.name));

    setPending(true);
    setFeedback({});
    try {
      const created = await createReferenceUploadAction({}, data);
      if (!created.ok || !created.uploadUrl || !created.videoId) {
        setFeedback({ error: created.error ?? "Could not start the import." });
        return;
      }
      const upload = await fetch(created.uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": file.type || "application/octet-stream" },
      });
      if (!upload.ok) {
        setFeedback({ error: "The upload failed. Please try again." });
        return;
      }
      const finalize = new FormData();
      finalize.set("videoId", created.videoId);
      const finalized = await finalizeReferenceUploadAction({}, finalize);
      if (!finalized.ok) {
        setFeedback({ error: finalized.error ?? "Could not finalize the import." });
        return;
      }
      router.push(`/analyzer/${created.videoId}`);
    } catch {
      setFeedback({ error: "Something went wrong while importing." });
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ref-file">Video file</Label>
        <input
          id="ref-file"
          name="file"
          type="file"
          accept={ACCEPT}
          required
          className="block w-full rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground file:mr-3 file:rounded-md file:border-0 file:bg-surface-raised file:px-3 file:py-1.5 file:text-sm file:text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ref-name">Name</Label>
        <Input
          id="ref-name"
          name="name"
          required
          maxLength={160}
          placeholder="e.g. Competitor explainer (60s)"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ref-description">Description (optional)</Label>
        <Input
          id="ref-description"
          name="description"
          maxLength={2000}
          placeholder="What this video does well"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ref-project">Project (optional)</Label>
        <Select id="ref-project" name="projectId" defaultValue="">
          <option value="">No project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>
      <FormFeedback state={feedback} />
      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Uploading…
            </>
          ) : (
            <>
              <Upload className="h-4 w-4" aria-hidden="true" /> Upload & import
            </>
          )}
        </Button>
      </div>
    </form>
  );
}
