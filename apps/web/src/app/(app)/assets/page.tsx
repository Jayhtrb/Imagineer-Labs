import type { Metadata } from "next";
import { Images } from "lucide-react";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";

export const metadata: Metadata = { title: "Assets" };

export default function AssetsPage() {
  return (
    <>
      <PageHeader
        title="Assets"
        description="Images, audio and footage shared across your workspace."
      />
      <EmptyState
        icon={Images}
        title="Your library is empty"
        description="Asset uploads will be backed by Supabase Storage with per-workspace access rules."
      />
    </>
  );
}
