"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { planBlueprintAction, type PlanBlueprintState } from "../actions";

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";
const LABEL = "mb-1.5 block text-[13px] font-semibold text-foreground/80";

export interface ProfileOption {
  id: string;
  name: string;
  version: number;
  slug: string;
}

export function BlueprintForm({ profiles }: { profiles: ProfileOption[] }) {
  const [state, action, pending] = useActionState<PlanBlueprintState, FormData>(
    planBlueprintAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-4">
      <div>
        <label htmlFor="intent" className={LABEL}>
          Creative intent
        </label>
        <textarea
          id="intent"
          name="intent"
          required
          minLength={3}
          maxLength={3000}
          rows={6}
          className={`${FIELD} resize-y`}
          placeholder="Describe the video you want to make — the topic, the treatment, what it needs to do. E.g. “A 60-second 2D animated explainer that shows how AI turns a question into an answer, with motion and a friendly voiceover.”"
        />
        <p className="mt-1.5 text-xs text-muted">
          The AI Director analyses what this production actually requires, selects capabilities from
          the live catalogue, reports gaps and proposes alternatives. Planning does not start a
          production.
        </p>
      </div>
      <div>
        <label htmlFor="channelProfileId" className={LABEL}>
          Channel profile
        </label>
        <select
          id="channelProfileId"
          name="channelProfileId"
          className="neo-select w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground"
        >
          <option value="">Most recently approved profile</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} · v{profile.version}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="platform" className={LABEL}>
            Platform
          </label>
          <select
            id="platform"
            name="platform"
            className="neo-select w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground"
          >
            <option value="">Channel default</option>
            <option value="youtube">YouTube</option>
            <option value="youtube_shorts">YouTube Shorts</option>
            <option value="tiktok">TikTok</option>
            <option value="instagram_reels">Instagram Reels</option>
            <option value="instagram_feed">Instagram Feed</option>
            <option value="linkedin">LinkedIn</option>
            <option value="x">X</option>
          </select>
        </div>
        <div>
          <label htmlFor="aspectRatio" className={LABEL}>
            Aspect ratio
          </label>
          <select
            id="aspectRatio"
            name="aspectRatio"
            className="neo-select w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground"
          >
            <option value="">Channel default</option>
            <option value="16:9">16:9 landscape</option>
            <option value="9:16">9:16 vertical</option>
            <option value="1:1">1:1 square</option>
            <option value="4:5">4:5 portrait</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="durationSeconds" className={LABEL}>
          Target duration (seconds)
        </label>
        <input
          id="durationSeconds"
          name="durationSeconds"
          type="number"
          min={10}
          max={600}
          step={1}
          defaultValue={60}
          className={FIELD}
        />
      </div>
      <FormFeedback state={state} />
      <Button type="submit" disabled={pending}>
        {pending ? "Analysing intent & planning capabilities…" : "Plan capability blueprint"}
      </Button>
    </form>
  );
}
