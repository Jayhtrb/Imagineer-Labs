import { hasRoleAtLeast } from "@imagineer/shared";
import { TrendingUp } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { listReviews } from "@/lib/skills/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import { ReviewForm } from "./_components/review-form";
import { ReviewList } from "./_components/review-list";

export const metadata: Metadata = { title: "Virality Lab" };

export default async function ViralityPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) {
    return (
      <>
        <PageHeader
          title="Virality Lab"
          description="Score a hook, script or storyboard for virality before you produce it."
        />
        <EmptyState
          icon={TrendingUp}
          title="No workspace available"
          description="Sign in with Supabase configured to use the Virality Lab."
        />
      </>
    );
  }

  const reviews = await listReviews(await createClient(), workspace.id);
  const canEdit = hasRoleAtLeast(workspace.role, "member");
  const canDelete = hasRoleAtLeast(workspace.role, "admin");

  return (
    <>
      <PageHeader
        title="Virality Lab"
        description="Score a hook, script or storyboard for virality — then act on specific, ranked fixes before you produce anything."
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-label="Run a review">
          <ReviewForm canEdit={canEdit} />
        </section>
        <section aria-label="Past reviews" className="min-w-0">
          <h2 className="mb-3 text-sm font-semibold text-foreground">Past reviews</h2>
          {reviews.length === 0 ? (
            <EmptyState
              icon={TrendingUp}
              title="No reviews yet"
              description="Run your first review to see a score breakdown and actionable feedback."
            />
          ) : (
            <ReviewList reviews={reviews} canDelete={canDelete} />
          )}
        </section>
      </div>
    </>
  );
}
