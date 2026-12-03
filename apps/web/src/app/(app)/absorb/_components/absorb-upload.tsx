"use client";

import { Loader2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback, type FeedbackState } from "@/components/ui/form-feedback";
import { Input, Label } from "@/components/ui/input";
import { createReferenceUploadAction, finalizeReferenceUploadAction } from "../../analyzer/actions";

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
      return "application/octet-stream";
  }
}

/** Upload a reference video for the Absorb flow (reuses the analyzer upload). */
export function AbsorbUpload() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState>({});

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fileInput = form.elements.namedItem("file") as HTMLInputElement | null;
    const file = fileInput?.files?.[0];
    if (!file) {
      setFeedback({ error: "Choose a video file." });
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
        setFeedback({ error: created.error ?? "Could not start the upload." });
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
        setFeedback({ error: finalized.error ?? "Could not finalize the upload." });
        return;
      }
      form.reset();
      setFeedback({ message: "Uploaded. The worker will analyze it shortly." });
      router.refresh();
    } catch {
      setFeedback({ error: "Something went wrong while uploading." });
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="absorb-file">Reference video</Label>
        <input
          id="absorb-file"
          name="file"
          type="file"
          accept={ACCEPT}
          required
          className="block w-full rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground file:mr-3 file:rounded-md file:border-0 file:bg-surface-raised file:px-3 file:py-1.5 file:text-sm file:text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none"
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="absorb-name">Name</Label>
          <Input
            id="absorb-name"
            name="name"
            required
            maxLength={160}
            placeholder="Viral hook style"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="absorb-description">What to learn (optional)</Label>
          <Input
            id="absorb-description"
            name="description"
            maxLength={2000}
            placeholder="Fast cuts, punchy hook, b-roll"
          />
        </div>
      </div>
      <FormFeedback state={feedback} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> Uploading…
            </>
          ) : (
            <>
              <Upload className="mr-2 h-4 w-4" aria-hidden="true" /> Upload reference video
            </>
          )}
        </Button>
      </div>
    </form>
  );
}
