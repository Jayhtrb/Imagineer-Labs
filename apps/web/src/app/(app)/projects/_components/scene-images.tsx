"use client";

import { ImagePlus, RefreshCw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import type { LibraryItem } from "@/lib/visual-assets/studio";
import {
  insertIntoSceneAction,
  regenerateSceneImageAction,
  removeSceneImageAction,
} from "../../assets/actions";
import { ActionForm, AssetImage, SubmitButton } from "../../assets/_components/studio-ui";

export interface SceneImageRow {
  id: string;
  name: string;
  /** Library asset currently shown (via the studio layer), with a preview URL. */
  current: { libraryAssetId: string; url: string | null; label: string | null } | null;
}

/**
 * Creative Mode: choose an approved library image for each scene. Every change
 * is an explicit action saved as a new revision (undo via Code Mode → History).
 */
export function SceneImages({
  projectId,
  compositionId,
  revision,
  scenes,
  library,
  canEdit,
}: {
  projectId: string;
  compositionId: string;
  revision: number;
  scenes: SceneImageRow[];
  library: LibraryItem[];
  canEdit: boolean;
}) {
  const [picking, setPicking] = useState<SceneImageRow | null>(null);
  const usable = library.filter((i) => i.usable);
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {scenes.map((scene) => (
          <li
            key={scene.id}
            className="flex items-center gap-3 rounded-lg border border-border bg-surface-raised p-2"
            aria-label={`Scene image: ${scene.name}`}
          >
            <AssetImage
              image={scene.current?.url ? { url: scene.current.url, width: 160, height: 90 } : null}
              alt={scene.current?.label ?? `No image for ${scene.name}`}
              className="aspect-video w-24 shrink-0 rounded-md"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{scene.name}</p>
              <p className="truncate text-xs text-subtle">
                {scene.current ? (scene.current.label ?? "Library image") : "No image"}
              </p>
            </div>
            {canEdit && (
              <div className="flex shrink-0 gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => setPicking(scene)}>
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  {scene.current ? "Replace" : "Choose"}
                </Button>
                {canEdit && (
                  <ActionForm action={regenerateSceneImageAction} feedback={false}>
                    {(pending) => (
                      <>
                        <input type="hidden" name="compositionId" value={compositionId} />
                        <input type="hidden" name="sceneId" value={scene.id} />
                        <input type="hidden" name="revision" value={revision} />
                        <SubmitButton
                          pending={pending}
                          variant="secondary"
                          ariaLabel={`Regenerate image for ${scene.name}`}
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        </SubmitButton>
                      </>
                    )}
                  </ActionForm>
                )}
                {scene.current && (
                  <ActionForm action={removeSceneImageAction} feedback={false}>
                    {(pending) => (
                      <>
                        <input type="hidden" name="compositionId" value={compositionId} />
                        <input type="hidden" name="sceneId" value={scene.id} />
                        <input type="hidden" name="revision" value={revision} />
                        <SubmitButton
                          pending={pending}
                          variant="ghost"
                          ariaLabel={`Remove image from ${scene.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </SubmitButton>
                      </>
                    )}
                  </ActionForm>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Link
        href={`/projects/${projectId}/studio?composition=${compositionId}`}
        className="text-sm text-orange-300 hover:text-orange-200"
      >
        Generate scene visuals in the Visual Asset Studio →
      </Link>
      <Modal
        open={!!picking}
        onClose={() => setPicking(null)}
        title={picking ? `Image for “${picking.name}”` : ""}
        description="Approved images and uploads from this project's library. Inserting saves a new revision."
        className="max-w-4xl"
      >
        {picking &&
          (usable.length === 0 ? (
            <p className="text-sm text-muted">
              No approved images yet.{" "}
              <Link href={`/projects/${projectId}/studio`} className="text-orange-300">
                Generate and approve some in the Visual Asset Studio
              </Link>
              , or upload one in Assets.
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {usable.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-surface-raised p-2"
                >
                  <AssetImage
                    image={item.image}
                    alt={item.candidate?.prompt ?? item.name}
                    className="aspect-video w-full rounded-md"
                  />
                  <p className="line-clamp-2 text-xs text-muted">
                    {item.candidate?.prompt ?? item.name}
                  </p>
                  <ActionForm action={insertIntoSceneAction} onDone={() => setPicking(null)}>
                    {(pending) => (
                      <>
                        <input type="hidden" name="compositionId" value={compositionId} />
                        <input type="hidden" name="sceneId" value={picking.id} />
                        <input type="hidden" name="revision" value={revision} />
                        <input type="hidden" name="libraryAssetId" value={item.id} />
                        <SubmitButton
                          pending={pending}
                          variant="accent"
                          disabled={picking.current?.libraryAssetId === item.id}
                          className="w-full"
                        >
                          {picking.current?.libraryAssetId === item.id
                            ? "Current image"
                            : "Use in this scene"}
                        </SubmitButton>
                      </>
                    )}
                  </ActionForm>
                </li>
              ))}
            </ul>
          ))}
      </Modal>
    </div>
  );
}
