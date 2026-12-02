import { Badge } from "@/components/ui/badge";
import type { ReferenceStatus } from "@/lib/analyzer/service";

const TONE: Record<ReferenceStatus, "neutral" | "orange" | "purple" | "success" | "warning"> = {
  uploaded: "neutral",
  probing: "warning",
  probed: "purple",
  analyzed: "success",
  failed: "orange",
};

const LABEL: Record<ReferenceStatus, string> = {
  uploaded: "Uploaded",
  probing: "Probing",
  probed: "Probed",
  analyzed: "Analyzed",
  failed: "Failed",
};

export function StatusBadge({ status }: { status: ReferenceStatus }) {
  return <Badge tone={TONE[status]}>{LABEL[status]}</Badge>;
}
