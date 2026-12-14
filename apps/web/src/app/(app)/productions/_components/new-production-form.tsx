"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { startProductionAction, type StartProductionState } from "../actions";

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";
const LABEL = "mb-1.5 block text-[13px] font-semibold text-foreground/80";

export interface ProfileOption {
  id: string;
  name: string;
  version: number;
  slug: string;
}

export function NewProductionForm({ profiles }: { profiles: ProfileOption[] }) {
  const [state, action, pending] = useActionState<StartProductionState, FormData>(
    startProductionAction,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-4">
      <div>
        <label htmlFor="topic" className={LABEL}>
          Topic
        </label>
        <input
          id="topic"
          name="topic"
          required
          minLength={3}
          maxLength={500}
          className={FIELD}
          placeholder="How artificial intelligence works"
        />
      </div>
      <div>
        <label htmlFor="creativeBrief" className={LABEL}>
          Creative brief <span className="font-normal text-subtle">(optional)</span>
        </label>
        <textarea
          id="creativeBrief"
          name="creativeBrief"
          rows={3}
          className={`${FIELD} resize-none`}
          placeholder="Audience, angle, must-cover points, things to avoid..."
        />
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
        <p className="mt-1.5 text-xs text-muted">
          Only approved channel profiles are used. Approve a draft on the Channels page first.
        </p>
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
          <label htmlFor="durationSeconds" className={LABEL}>
            Duration (seconds)
          </label>
          <input
            id="durationSeconds"
            name="durationSeconds"
            type="number"
            min={10}
            max={600}
            placeholder="Channel default"
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor="durationToleranceSeconds" className={LABEL}>
            Duration tolerance (seconds, optional)
          </label>
          <input
            id="durationToleranceSeconds"
            name="durationToleranceSeconds"
            type="number"
            min={0}
            max={120}
            step="0.5"
            placeholder="Default: max(2s, 10%)"
            className={FIELD}
          />
        </div>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className={LABEL}>Include in this production</legend>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="includeImages"
            defaultChecked
            className="h-4 w-4 accent-orange-500"
          />
          AI-generated scene images
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="includeNarration"
            defaultChecked
            className="h-4 w-4 accent-orange-500"
          />
          Voiceover narration
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input type="checkbox" name="includeResearch" className="h-4 w-4 accent-orange-500" />
          Web research
          <span className="text-xs text-subtle">
            (stage is skipped until a research provider is connected)
          </span>
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="includeSceneProduction"
            className="h-4 w-4 accent-orange-500"
          />
          AI video / 3D scenes
          <span className="text-xs text-subtle">
            (stage is skipped until a video provider is connected)
          </span>
        </label>
      </fieldset>
      <fieldset className="flex flex-col gap-3 rounded-[18px] border border-border bg-white/45 p-3.5">
        <legend className="px-1 text-[11px] font-bold tracking-[0.14em] text-subtle uppercase">
          Budget limits (optional, enforced before every stage)
        </legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="maxCostUsd" className={LABEL}>
              Max provider cost (USD)
            </label>
            <input
              id="maxCostUsd"
              name="maxCostUsd"
              type="number"
              min={0}
              step="0.01"
              placeholder="Unlimited"
              className={FIELD}
            />
          </div>
          <div>
            <label htmlFor="maxTokens" className={LABEL}>
              Max tokens
            </label>
            <input
              id="maxTokens"
              name="maxTokens"
              type="number"
              min={0}
              step={1}
              placeholder="Unlimited"
              className={FIELD}
            />
          </div>
          <div>
            <label htmlFor="maxImages" className={LABEL}>
              Max generated images
            </label>
            <input
              id="maxImages"
              name="maxImages"
              type="number"
              min={0}
              step={1}
              placeholder="Unlimited"
              className={FIELD}
            />
          </div>
          <div>
            <label htmlFor="maxNarrationCharacters" className={LABEL}>
              Max narration characters
            </label>
            <input
              id="maxNarrationCharacters"
              name="maxNarrationCharacters"
              type="number"
              min={0}
              step={1}
              placeholder="Unlimited"
              className={FIELD}
            />
          </div>
        </div>
        <label className="flex items-start gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            name="allowUnknownCosts"
            className="mt-0.5 h-4 w-4 accent-orange-500"
          />
          <span>
            Allow unknown provider costs when a cost cap is set. Off by default: if pricing is not
            configured, the run stops safely <strong>before</strong> the provider is called rather
            than risk exceeding the cap.
          </span>
        </label>
      </fieldset>
      <p className="rounded-[14px] bg-white/50 px-3.5 py-2.5 text-xs leading-relaxed text-muted">
        The AI Director plans the production now; the{" "}
        <strong className="text-foreground">background production worker</strong> executes the
        persisted stages. You can close this tab — the production keeps running. The finished
        package stays <strong className="text-foreground">Awaiting review</strong> — nothing is
        published automatically.
      </p>
      <FormFeedback state={{ error: state.error }} />
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Planning with the AI Director…" : "Start production"}
      </Button>
    </form>
  );
}
