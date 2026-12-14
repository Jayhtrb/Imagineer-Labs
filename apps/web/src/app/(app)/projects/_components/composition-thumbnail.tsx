import { getCompositionDuration, parseComposition } from "@imagineer/video-core";
import { CompositionFrame } from "@imagineer/video-react";
import { FileWarning } from "lucide-react";

/** Server-rendered still of a composition (inline SVG — no render job needed). */
export function CompositionThumbnail({ spec, id }: { spec: unknown; id: string }) {
  const parsed = parseComposition(spec);
  if (!parsed.success) {
    return (
      <div className="flex aspect-video items-center justify-center bg-graphite-200 text-subtle">
        <FileWarning className="h-6 w-6" aria-hidden="true" />
      </div>
    );
  }
  const c = parsed.composition;
  const frame = Math.floor(getCompositionDuration(c) * 0.15);
  return (
    <div className="flex aspect-video items-center justify-center overflow-hidden bg-[#0e1022]">
      <CompositionFrame
        composition={c}
        frame={frame}
        idPrefix={`thumb-${id}`}
        width="100%"
        height="100%"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
        className="block"
      />
    </div>
  );
}
