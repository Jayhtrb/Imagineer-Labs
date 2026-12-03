import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { VisionAnalysis } from "@/lib/analyzer/vision";
import { VisionButton } from "./detail-actions";

/**
 * Keyframes extracted by the worker plus the vision-model analysis of the
 * animation language (motion, transitions, type, colour, pacing, likely tool).
 */
export function FramesPanel({
  videoId,
  frames,
  vision,
  visionModel,
  canEdit,
}: {
  videoId: string;
  frames: { url: string | null; at: number }[];
  vision: VisionAnalysis | null;
  visionModel: string | null;
  canEdit: boolean;
}) {
  if (frames.length === 0 && !vision) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Frames &amp; animation</CardTitle>
        <CardDescription>
          Representative frames extracted by the worker, analyzed by a vision model to learn the
          actual animation style.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {frames.length > 0 && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {frames.map((frame, index) => (
              <figure key={index} className="overflow-hidden rounded-md border border-border">
                {frame.url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived storage URL
                  <img
                    src={frame.url}
                    alt={`Frame at ${frame.at.toFixed(1)}s`}
                    className="aspect-video w-full object-cover"
                  />
                ) : (
                  <div className="aspect-video w-full bg-surface-raised" />
                )}
                <figcaption className="px-2 py-1 text-[11px] text-subtle">
                  {frame.at.toFixed(1)}s
                </figcaption>
              </figure>
            ))}
          </div>
        )}

        {vision ? (
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="purple">{vision.likely_tool.replace("_", " ")}</Badge>
              <span className="text-xs text-subtle">
                {Math.round(vision.confidence * 100)}% confident
                {visionModel ? ` · ${visionModel}` : ""}
              </span>
            </div>
            <p className="text-muted">{vision.animation_style}</p>
            {vision.tool_reason && <p className="text-xs text-subtle">{vision.tool_reason}</p>}
            <dl className="grid gap-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold text-foreground">Motion</dt>
                <dd className="text-muted">{vision.motion.join(" · ") || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-foreground">Transitions</dt>
                <dd className="text-muted">{vision.transitions.join(" · ") || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-foreground">Typography</dt>
                <dd className="text-muted">{vision.typography || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-foreground">Colour</dt>
                <dd className="text-muted">{vision.color || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-foreground">Pacing</dt>
                <dd className="text-muted">{vision.pacing || "—"}</dd>
              </div>
            </dl>
            {vision.reusable_recipe.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-foreground">Reusable recipe</p>
                <ul className="list-disc pl-5 text-muted">
                  {vision.reusable_recipe.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : canEdit && frames.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted">
              Analyze these frames to learn the animation style and likely tool.
            </p>
            <VisionButton videoId={videoId} enabled />
          </div>
        ) : (
          <p className="text-sm text-subtle">No vision analysis yet.</p>
        )}
      </CardContent>
    </Card>
  );
}
