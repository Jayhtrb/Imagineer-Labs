"use client";

import Link from "next/link";
import { useActionState } from "react";
import type { ChannelProfileContent } from "@imagineer/production";
import { Button, buttonClassName } from "@/components/ui/button";
import { FormFeedback } from "@/components/ui/form-feedback";
import { saveChannelProfileAction, type ChannelFormState } from "../actions";

const FIELD =
  "neo-field w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground placeholder:text-subtle focus:border-orange-400/70 focus:ring-2 focus:ring-orange-500/25 focus:outline-none";
const LABEL = "mb-1.5 block text-[13px] font-semibold text-foreground/80";
const HINT = "mt-1 text-xs text-subtle";

const PLATFORMS = [
  ["youtube", "YouTube"],
  ["youtube_shorts", "YouTube Shorts"],
  ["tiktok", "TikTok"],
  ["instagram_reels", "Instagram Reels"],
  ["instagram_feed", "Instagram Feed"],
  ["linkedin", "LinkedIn"],
  ["x", "X"],
] as const;

const ASPECTS = ["16:9", "9:16", "1:1", "4:5"] as const;

export function ChannelProfileForm({
  profileId,
  fromProfileId,
  initialName,
  initialContent,
  submitLabel,
}: {
  profileId?: string;
  fromProfileId?: string;
  initialName: string;
  initialContent: ChannelProfileContent;
  submitLabel: string;
}) {
  const [state, action, pending] = useActionState<ChannelFormState, FormData>(
    saveChannelProfileAction,
    {},
  );
  const c = initialContent;
  return (
    <form action={action} className="flex flex-col gap-5">
      {profileId && <input type="hidden" name="profileId" value={profileId} />}
      {fromProfileId && <input type="hidden" name="fromProfileId" value={fromProfileId} />}
      <input type="hidden" name="formatsJson" value={JSON.stringify(c.formats)} />
      <input type="hidden" name="recurringAssetsJson" value={JSON.stringify(c.recurringAssets)} />
      <input type="hidden" name="narrationConnectionId" value={c.narration.connectionId ?? ""} />
      <input type="hidden" name="narrationModelId" value={c.narration.modelId ?? ""} />

      <div>
        <label htmlFor="channel-name" className={LABEL}>
          Channel name
        </label>
        <input
          id="channel-name"
          name="name"
          required
          minLength={2}
          maxLength={120}
          defaultValue={initialName}
          className={FIELD}
          placeholder="e.g. AI Explained"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="channel-identity" className={LABEL}>
            Identity
          </label>
          <textarea
            id="channel-identity"
            name="identity"
            rows={2}
            maxLength={500}
            defaultValue={c.identity}
            className={`${FIELD} resize-none`}
            placeholder="Who the channel is and what it stands for"
          />
        </div>
        <div>
          <label htmlFor="channel-audience" className={LABEL}>
            Audience
          </label>
          <textarea
            id="channel-audience"
            name="audience"
            rows={2}
            maxLength={500}
            defaultValue={c.audience}
            className={`${FIELD} resize-none`}
            placeholder="Curious beginners, early-career engineers..."
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="channel-tone" className={LABEL}>
            Tone
          </label>
          <input
            id="channel-tone"
            name="tone"
            maxLength={200}
            defaultValue={c.tone}
            className={FIELD}
            placeholder="Clear, warm, evidence-led"
          />
        </div>
        <div>
          <label htmlFor="channel-language" className={LABEL}>
            Language
          </label>
          <input
            id="channel-language"
            name="language"
            maxLength={20}
            defaultValue={c.language}
            className={FIELD}
            placeholder="en"
          />
        </div>
        <div>
          <label htmlFor="channel-platform" className={LABEL}>
            Default platform
          </label>
          <select
            id="channel-platform"
            name="defaultPlatform"
            defaultValue={c.defaultPlatform}
            className="neo-select w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground"
          >
            {PLATFORMS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="channel-aspect" className={LABEL}>
            Default aspect ratio
          </label>
          <select
            id="channel-aspect"
            name="aspectRatio"
            defaultValue={c.aspectRatio}
            className="neo-select w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground"
          >
            {ASPECTS.map((aspect) => (
              <option key={aspect} value={aspect}>
                {aspect}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="channel-duration" className={LABEL}>
            Default duration (seconds)
          </label>
          <input
            id="channel-duration"
            name="defaultDurationSeconds"
            type="number"
            min={5}
            max={600}
            defaultValue={c.defaultDurationSeconds}
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor="channel-pace" className={LABEL}>
            Narration pace
          </label>
          <select
            id="channel-pace"
            name="pace"
            defaultValue={c.narration.pace}
            className="neo-select w-full rounded-[14px] px-3.5 py-2.5 text-sm text-foreground"
          >
            <option value="slow">Slow</option>
            <option value="measured">Measured</option>
            <option value="brisk">Brisk</option>
          </select>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="channel-palette" className={LABEL}>
            Brand palette (comma separated colors)
          </label>
          <input
            id="channel-palette"
            name="palette"
            maxLength={300}
            defaultValue={c.visualStyle.palette.join(", ")}
            className={FIELD}
            placeholder="#0b1220, #ff5a36, #ffffff"
          />
          <p className={HINT}>Used as the composition background, accent and image style hints.</p>
        </div>
        <div>
          <label htmlFor="channel-typography" className={LABEL}>
            Typography notes
          </label>
          <input
            id="channel-typography"
            name="typography"
            maxLength={300}
            defaultValue={c.visualStyle.typography}
            className={FIELD}
            placeholder="Bold geometric sans, generous spacing"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="channel-motion" className={LABEL}>
            Motion notes
          </label>
          <input
            id="channel-motion"
            name="motion"
            maxLength={300}
            defaultValue={c.visualStyle.motion}
            className={FIELD}
            placeholder="Calm slides, short fades, no whip pans"
          />
        </div>
        <div>
          <label htmlFor="channel-visual-notes" className={LABEL}>
            Visual style notes
          </label>
          <textarea
            id="channel-visual-notes"
            name="visualNotes"
            rows={2}
            maxLength={1000}
            defaultValue={c.visualStyle.notes}
            className={`${FIELD} resize-none`}
            placeholder="Editorial 3D-style illustrations, deep navy scenes, warm accent lighting"
          />
        </div>
      </div>

      <fieldset className="rounded-[18px] border border-white/70 bg-white/40 p-4">
        <legend className="px-1 text-[13px] font-semibold text-foreground/80">Narration</legend>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="narrationEnabled"
            defaultChecked={c.narration.enabled}
            className="h-4 w-4 accent-orange-500"
          />
          Use voiceover narration by default
        </label>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="channel-voice-id" className={LABEL}>
              Preferred voice ID <span className="font-normal text-subtle">(optional)</span>
            </label>
            <input
              id="channel-voice-id"
              name="voiceId"
              maxLength={200}
              defaultValue={c.narration.voiceId ?? ""}
              className={FIELD}
              placeholder="Leave empty to use the first available voice"
            />
          </div>
          <div>
            <label htmlFor="channel-voice-name" className={LABEL}>
              Preferred voice name <span className="font-normal text-subtle">(optional)</span>
            </label>
            <input
              id="channel-voice-name"
              name="voiceName"
              maxLength={200}
              defaultValue={c.narration.voiceName ?? ""}
              className={FIELD}
              placeholder="e.g. Rachel"
            />
          </div>
        </div>
        <div className="mt-3">
          <label htmlFor="channel-narration-notes" className={LABEL}>
            Narration notes
          </label>
          <input
            id="channel-narration-notes"
            name="narrationNotes"
            maxLength={500}
            defaultValue={c.narration.notes}
            className={FIELD}
            placeholder="Warm, unhurried delivery; pause after key numbers"
          />
        </div>
      </fieldset>

      <div>
        <label htmlFor="channel-rules" className={LABEL}>
          Production rules (one per line)
        </label>
        <textarea
          id="channel-rules"
          name="rules"
          rows={4}
          maxLength={3000}
          defaultValue={c.rules.join("\n")}
          className={`${FIELD} resize-y`}
          placeholder={
            "Always cite the source of a statistic.\nNever use fear-based hooks.\nEnd every video with a one-sentence takeaway."
          }
        />
        <p className={HINT}>
          These rules are passed to the AI Director on every production that uses this profile.
        </p>
      </div>

      <FormFeedback state={{ error: state.error }} />

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </Button>
        <Link href="/channels" className={buttonClassName({ variant: "secondary" })}>
          Cancel
        </Link>
      </div>
    </form>
  );
}
