import type { Metadata } from "next";
import { Clapperboard } from "lucide-react";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";

export const metadata: Metadata = { title: "Renders" };

export default function RendersPage() {
  return (
    <>
      <PageHeader title="Renders" description="Video rendering jobs and outputs." />
      <EmptyState
        icon={Clapperboard}
        title="Rendering is coming soon"
        description="Video generation is not part of this release."
      />
    </>
  );
}
