"use client";

import { ASPECT_RATIOS } from "@imagineer/images";
import {
  Columns2,
  ImagePlus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
  Wand2,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import type { LibraryItem, SceneProposal, StudioCandidate } from "@/lib/visual-assets/studio";
import { cn } from "@/lib/utils";
import {
  generateCustomAction,
  generateForSceneAction,
  insertIntoSceneAction,
  regenerateAction,
  retryCandidatesAction,
  uploadAction,
} from "../actions";
import {
  ActionForm,
  AssetImage,
  CandidateViewer,
  CompareView,
  ModelSelect,
  ReviewButtons,
  StatusBadge,
  SubmitButton,
  type ModelChoice,
} from "./studio-ui";

export interface StudioComposition {
  id: string;
  name: string;
  revision: number;
  scenes: { id: string; name: string }[];
  /** Scene id → library asset id currently shown by the studio layer. */
  sceneImages: Record<string, string>;
}

interface Props {
  projectId: string;
  storyboard: { sessionId: string; title: string; scenes: SceneProposal[] } | null;
  composition: StudioComposition | null;
  candidates: StudioCandidate[];
  uploads: LibraryItem[];
  models: ModelChoice[];
  canEdit: boolean;
}

const FILTERS = {
  active: "All except archived",
  review: "Needs review",
  approved: "Approved & in use",
  rejected: "Rejected",
  failed: "Failed",
  archived: "Archived",
  all: "Everything (full history)",
} as const;
type Filter = keyof typeof FILTERS;

function matchesFilter(c: StudioCandidate, filter: Filter): boolean {
  switch (filter) {
    case "active":
      return c.status !== "archived";
    case "review":
      return c.status === "generated";
    case "approved":
      return c.status === "approved" || c.status === "attached";
    case "rejected":
      return c.status === "rejected";
    case "failed":
      return c.status === "failed" || c.status === "proposed";
    case "archived":
      return c.status === "archived";
    case "all":
      return true;
  }
}

interface Batch {
  batchId: string;
  candidates: StudioCandidate[];
  first: StudioCandidate;
}

function groupBatches(candidates: StudioCandidate[]): Batch[] {
  const map = new Map<string, StudioCandidate[]>();
  for (const c of candidates) map.set(c.batchId, [...(map.get(c.batchId) ?? []), c]);
  return [...map.values()].map((list) => {
    const sorted = [...list].sort((a, b) => a.index - b.index);
    return { batchId: sorted[0]!.batchId, candidates: sorted, first: sorted[0]! };
  });
}

export function StudioWorkspace({
  projectId,
  storyboard,
  composition,
  candidates,
  uploads,
  models,
  canEdit,
}: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("active");
  const [provider, setProvider] = useState("all");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [compare, setCompare] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);

  const byId = useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates]);
  const providers = useMemo(
    () => [...new Set(candidates.flatMap((c) => (c.provider ? [c.provider] : [])))],
    [candidates],
  );
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = candidates.filter(
      (c) =>
        matchesFilter(c, filter) &&
        (provider === "all" || c.provider === provider) &&
        (!q ||
          c.prompt.toLowerCase().includes(q) ||
          (c.model ?? "").toLowerCase().includes(q) ||
          (c.sourceSceneId ?? "").toLowerCase().includes(q)),
    );
    return sort === "newest" ? list : [...list].reverse();
  }, [candidates, filter, provider, query, sort]);
  const batches = useMemo(() => groupBatches(visible), [visible]);

  const sceneIds = new Set(storyboard?.scenes.map((s) => s.sceneId) ?? []);
  const sceneTitle = (id: string | null) =>
    storyboard?.scenes.find((s) => s.sceneId === id)?.title ?? undefined;
  const isSceneBatch = (b: Batch) =>
    !!storyboard &&
    b.first.sourceSessionId === storyboard.sessionId &&
    !!b.first.sourceSceneId &&
    sceneIds.has(b.first.sourceSceneId);
  const otherBatches = batches.filter((b) => !isSceneBatch(b));

  const toggleCompare = (id: string) =>
    setCompare((list) =>
      list.includes(id) ? list.filter((x) => x !== id) : list.length >= 4 ? list : [...list, id],
    );
  const viewed = viewing ? (byId.get(viewing) ?? null) : null;

  const cardProps = {
    composition,
    canEdit,
    compare,
    onCompare: toggleCompare,
    onView: setViewing,
    models,
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="sticky top-16 z-10 -mx-1 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface/95 p-3 shadow-card backdrop-blur">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <Label htmlFor="studio-search">Search</Label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-subtle"
              aria-hidden="true"
            />
            <Input
              id="studio-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Prompt, model or scene"
              className="pl-9"
            />
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="studio-filter">Show</Label>
          <Select
            id="studio-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value as Filter)}
          >
            {Object.entries(FILTERS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="studio-provider">Provider</Label>
          <Select
            id="studio-provider"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
          >
            <option value="all">All providers</option>
            {providers.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="studio-sort">Sort</Label>
          <Select
            id="studio-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as "newest" | "oldest")}
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </Select>
        </div>
        <Button
          variant={compare.length > 1 ? "accent" : "secondary"}
          disabled={compare.length < 2}
          onClick={() => setComparing(true)}
        >
          <Columns2 className="h-4 w-4" aria-hidden="true" />
          Compare{compare.length ? ` (${compare.length})` : ""}
        </Button>
        {canEdit && (
          <>
            <Button variant="secondary" onClick={() => setCustomOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Custom prompt
            </Button>
            <Button variant="secondary" onClick={() => setUploadOpen(true)}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              Upload
            </Button>
          </>
        )}
      </div>

      {storyboard ? (
        storyboard.scenes.map((scene, i) => (
          <SceneSection
            key={scene.sceneId}
            index={i}
            scene={scene}
            sessionId={storyboard.sessionId}
            batches={batches.filter(
              (b) => isSceneBatch(b) && b.first.sourceSceneId === scene.sceneId,
            )}
            current={composition?.sceneImages[scene.sceneId]}
            {...cardProps}
          />
        ))
      ) : (
        <p className="rounded-lg border border-dashed border-border-strong p-6 text-center text-sm text-muted">
          This project has no AI Director storyboard yet. Create one in the AI Director to get
          per-scene visual prompts — or start from a custom prompt or an upload.
        </p>
      )}

      {(otherBatches.length > 0 || !storyboard) && (
        <Section
          title="Custom prompts & other storyboards"
          description="Candidates not tied to a scene of the storyboard above."
        >
          {otherBatches.length ? (
            otherBatches.map((b) => (
              <BatchView
                key={b.batchId}
                batch={b}
                sceneTitle={sceneTitle(b.first.sourceSceneId)}
                {...cardProps}
              />
            ))
          ) : (
            <p className="text-sm text-subtle">Nothing here yet.</p>
          )}
        </Section>
      )}

      <Section
        title="Uploads"
        description="Your own images in this project's library. Uploads are approved by the member who adds them and pass the same integrity checks."
      >
        {uploads.length ? (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {uploads.map((u) => (
              <li
                key={u.id}
                className="flex flex-col gap-2 rounded-lg border border-border bg-surface-raised p-2"
              >
                <AssetImage
                  image={u.image}
                  alt={u.name}
                  className="aspect-video w-full rounded-md"
                />
                <p className="truncate text-xs text-muted" title={u.name}>
                  {u.name} · {u.image.width}×{u.image.height}
                </p>
                {canEdit && composition && (
                  <InsertForm libraryAssetId={u.id} composition={composition} defaultScene={null} />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-subtle">No uploads in this project yet.</p>
        )}
      </Section>

      <CandidateViewer
        candidate={viewed}
        sceneTitle={sceneTitle(viewed?.sourceSceneId ?? null)}
        onClose={() => setViewing(null)}
        canEdit={canEdit}
      />
      <CompareView
        candidates={comparing ? compare.flatMap((id) => byId.get(id) ?? []) : []}
        onClose={() => setComparing(false)}
        canEdit={canEdit}
      />
      <Modal
        open={customOpen}
        onClose={() => setCustomOpen(false)}
        title="Generate from a custom prompt"
        description="For images that aren't tied to a storyboard scene."
        className="max-w-xl"
      >
        {customOpen && (
          <ActionForm
            action={generateCustomAction}
            onDone={() => setCustomOpen(false)}
            className="flex flex-col gap-4"
          >
            {(pending) => (
              <>
                <input type="hidden" name="projectId" value={projectId} />
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="custom-prompt">Prompt</Label>
                  <textarea
                    id="custom-prompt"
                    name="prompt"
                    required
                    rows={4}
                    maxLength={4000}
                    className={TEXTAREA}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="custom-negative">Avoid (optional)</Label>
                  <Input
                    id="custom-negative"
                    name="negativePrompt"
                    maxLength={2000}
                    placeholder="text, logos, watermarks"
                  />
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="custom-aspect">Aspect</Label>
                    <Select id="custom-aspect" name="aspectRatio" defaultValue="16:9">
                      {ASPECT_RATIOS.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <CountAndQuality idBase="custom" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="custom-model">Model</Label>
                  <ModelSelect id="custom-model" models={models} />
                </div>
                <div className="flex justify-end border-t border-border pt-4">
                  <SubmitButton
                    pending={pending}
                    variant="primary"
                    size="md"
                    disabled={!models.some((m) => m.live)}
                  >
                    <Wand2 className="h-4 w-4" aria-hidden="true" />
                    {pending ? "Generating…" : "Generate candidates"}
                  </SubmitButton>
                </div>
              </>
            )}
          </ActionForm>
        )}
      </Modal>
      <Modal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="Upload an image"
        description="PNG, JPEG or WebP up to 20 MB. Location and camera metadata are removed; the stored file is verified before it's usable."
      >
        {uploadOpen && <UploadForm projectId={projectId} onDone={() => setUploadOpen(false)} />}
      </Modal>
    </div>
  );
}

const TEXTAREA =
  "w-full rounded-md border border-border-strong bg-graphite-950 px-3 py-2 text-sm text-foreground focus:border-orange-500/60 focus:ring-2 focus:ring-orange-500/20 focus:outline-none";

function Section({
  title,
  description,
  children,
  id,
  aside,
}: {
  title: ReactNode;
  description?: string;
  children: ReactNode;
  id?: string;
  aside?: ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-40 rounded-lg border border-border bg-surface p-4 shadow-card sm:p-5"
    >
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {aside}
      </div>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

function CountAndQuality({ idBase }: { idBase: string }) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idBase}-count`}>Candidates</Label>
        <Select id={`${idBase}-count`} name="candidates" defaultValue="2">
          {[1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idBase}-quality`}>Quality</Label>
        <Select id={`${idBase}-quality`} name="quality" defaultValue="standard">
          <option value="draft">Draft</option>
          <option value="standard">Standard</option>
          <option value="high">High</option>
        </Select>
      </div>
    </>
  );
}

type CardProps = {
  composition: StudioComposition | null;
  canEdit: boolean;
  compare: string[];
  onCompare: (id: string) => void;
  onView: (id: string) => void;
  models: ModelChoice[];
};

function SceneSection({
  index,
  scene,
  sessionId,
  batches,
  current,
  ...cardProps
}: CardProps & {
  index: number;
  scene: SceneProposal;
  sessionId: string;
  batches: Batch[];
  current: string | undefined;
}) {
  const { canEdit, models, composition } = cardProps;
  const inComposition = composition?.scenes.some((s) => s.id === scene.sceneId);
  return (
    <Section
      id={`scene-${scene.sceneId}`}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-brand-gradient text-xs font-bold text-graphite-950">
            {index + 1}
          </span>
          {scene.title}
          <Badge tone="neutral">{scene.purpose}</Badge>
          {current && <Badge tone="success">Image in composition</Badge>}
          {composition && !inComposition && <Badge tone="warning">Not in composition</Badge>}
        </span>
      }
      description={scene.headline ? `On screen: “${scene.headline}”` : undefined}
    >
      {canEdit && (
        <details
          className="group rounded-lg border border-border bg-surface-raised"
          open={batches.length === 0}
        >
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm font-medium">
            <Sparkles className="h-4 w-4 text-orange-400" aria-hidden="true" />
            Visual prompt
            <span className="text-xs font-normal text-subtle">
              AI proposal from the scene direction — edit it before generating
            </span>
          </summary>
          <ActionForm
            action={generateForSceneAction}
            className="flex flex-col gap-3 border-t border-border p-3"
          >
            {(pending) => (
              <>
                <input type="hidden" name="sessionId" value={sessionId} />
                <input type="hidden" name="sceneId" value={scene.sceneId} />
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`prompt-${scene.sceneId}`}>Prompt</Label>
                  <textarea
                    id={`prompt-${scene.sceneId}`}
                    name="prompt"
                    required
                    rows={4}
                    maxLength={4000}
                    defaultValue={scene.prompt}
                    className={TEXTAREA}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`negative-${scene.sceneId}`}>Avoid</Label>
                  <Input
                    id={`negative-${scene.sceneId}`}
                    name="negativePrompt"
                    maxLength={2000}
                    defaultValue={scene.negativePrompt ?? ""}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-[repeat(2,minmax(0,8rem))_minmax(0,1fr)_auto] sm:items-end">
                  <CountAndQuality idBase={scene.sceneId} />
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`model-${scene.sceneId}`}>Model</Label>
                    <ModelSelect id={`model-${scene.sceneId}`} models={models} />
                  </div>
                  <SubmitButton
                    pending={pending}
                    variant="primary"
                    size="md"
                    disabled={!models.some((m) => m.live)}
                  >
                    <Wand2 className="h-4 w-4" aria-hidden="true" />
                    {pending ? "Generating…" : "Generate"}
                  </SubmitButton>
                </div>
                <p className="text-xs text-subtle">
                  Aspect {scene.aspectRatio}. Generated images are candidates — nothing is used
                  until you approve it and insert it into the scene.
                </p>
              </>
            )}
          </ActionForm>
        </details>
      )}
      {batches.length ? (
        batches.map((b) => (
          <BatchView key={b.batchId} batch={b} sceneTitle={scene.title} {...cardProps} />
        ))
      ) : (
        <p className="text-sm text-subtle">No candidates for this scene match the filters.</p>
      )}
    </Section>
  );
}

function BatchView({
  batch,
  sceneTitle,
  ...cardProps
}: CardProps & { batch: Batch; sceneTitle?: string }) {
  const { canEdit, models } = cardProps;
  const [more, setMore] = useState(false);
  const { first } = batch;
  const retryable = batch.candidates.filter(
    (c) => c.status === "failed" || c.status === "proposed",
  );
  const lastModel =
    first.provider && first.model
      ? models.find((m) => m.value.startsWith(`${first.provider}|${first.model}|`))?.value
      : undefined;
  return (
    <div className="rounded-lg border border-border bg-graphite-950/40 p-3">
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 text-sm">
          <p className="line-clamp-2 text-foreground" title={first.prompt}>
            {first.prompt}
          </p>
          <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-subtle">
            <span>
              {first.provider ? `${first.provider} · ${first.model}` : "Not generated yet"}
            </span>
            <span>
              {first.aspectRatio} · {first.quality}
            </span>
            <span>{new Date(first.createdAt).toLocaleString()}</span>
            {first.proposedPrompt && first.proposedPrompt !== first.prompt && (
              <span className="text-orange-300">prompt edited</span>
            )}
          </p>
        </div>
        {canEdit && (
          <div className="flex shrink-0 flex-wrap gap-2">
            {retryable.length > 0 && (
              <ActionForm action={retryCandidatesAction} className="flex items-center gap-2">
                {(pending) => (
                  <>
                    {retryable.map((c) => (
                      <input key={c.id} type="hidden" name="candidateId" value={c.id} />
                    ))}
                    <ModelSelect
                      models={models}
                      defaultValue={lastModel}
                      className="h-8 w-44 text-xs"
                    />
                    <SubmitButton pending={pending}>
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Retry {retryable.length}
                    </SubmitButton>
                  </>
                )}
              </ActionForm>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setMore((m) => !m)}
              aria-expanded={more}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              More alternatives
            </Button>
          </div>
        )}
      </div>
      {more && canEdit && (
        <ActionForm
          action={regenerateAction}
          onDone={() => setMore(false)}
          className="mb-3 flex flex-col gap-2 rounded-md border border-border bg-surface-raised p-3"
        >
          {(pending) => (
            <>
              <input type="hidden" name="batchId" value={batch.batchId} />
              <Label htmlFor={`regen-${batch.batchId}`}>Prompt for the new candidates</Label>
              <textarea
                id={`regen-${batch.batchId}`}
                name="prompt"
                rows={3}
                maxLength={4000}
                defaultValue={first.prompt}
                className={TEXTAREA}
              />
              <div className="flex flex-wrap items-end gap-2">
                <Select
                  name="candidates"
                  defaultValue="2"
                  aria-label="Candidates"
                  className="h-8 w-20 text-xs"
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
                <ModelSelect
                  models={models}
                  defaultValue={lastModel}
                  className="h-8 w-56 text-xs"
                />
                <SubmitButton pending={pending} variant="primary">
                  <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {pending ? "Generating…" : "Generate alternatives"}
                </SubmitButton>
              </div>
              <p className="text-xs text-subtle">
                Existing candidates are kept; the new ones form their own group.
              </p>
            </>
          )}
        </ActionForm>
      )}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {batch.candidates.map((c) => (
          <CandidateCard key={c.id} candidate={c} sceneTitle={sceneTitle} {...cardProps} />
        ))}
      </ul>
    </div>
  );
}

function CandidateCard({
  candidate: c,
  composition,
  canEdit,
  compare,
  onCompare,
  onView,
}: CardProps & { candidate: StudioCandidate; sceneTitle?: string }) {
  const selected = compare.includes(c.id);
  const usable = (c.status === "approved" || c.status === "attached") && !!c.image;
  const inScene =
    !!c.image &&
    !!composition &&
    Object.entries(composition.sceneImages).some(([, id]) => id === c.image!.assetId);
  return (
    <li
      className={cn(
        "flex flex-col gap-2 rounded-lg border bg-surface-raised p-2 transition-colors",
        selected ? "border-orange-500/60" : "border-border",
        c.status === "archived" && "opacity-60",
      )}
      aria-label={`Candidate ${c.index + 1}: ${STATUS(c)}`}
    >
      <button
        type="button"
        onClick={() => onView(c.id)}
        className="group relative block overflow-hidden rounded-md focus-visible:ring-2 focus-visible:ring-orange-500/60 focus-visible:outline-none"
        aria-label={`Open candidate ${c.index + 1}`}
      >
        {c.image ? (
          <AssetImage
            image={c.image}
            alt={c.prompt}
            className="aspect-video w-full transition-transform group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex aspect-video w-full items-center justify-center bg-graphite-900 px-3 text-center text-xs text-subtle">
            {c.status === "failed"
              ? (c.error ?? "Generation failed")
              : c.status === "generating"
                ? "Generating…"
                : "Not generated"}
          </div>
        )}
      </button>
      <div className="flex items-center justify-between gap-2">
        <StatusBadge status={c.status} />
        {c.image && (
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onCompare(c.id)}
              className="h-3.5 w-3.5 accent-orange-500"
            />
            Compare
          </label>
        )}
      </div>
      {canEdit && <ReviewButtons candidate={c} compact />}
      {canEdit && usable && composition && (
        <InsertForm
          libraryAssetId={c.image!.assetId}
          composition={composition}
          defaultScene={c.sourceSceneId}
          inScene={inScene}
        />
      )}
    </li>
  );
}

const STATUS = (c: StudioCandidate) => c.status;

/** Explicit insertion of an approved image into one scene of the composition. */
export function InsertForm({
  libraryAssetId,
  composition,
  defaultScene,
  inScene = false,
}: {
  libraryAssetId: string;
  composition: StudioComposition;
  defaultScene: string | null;
  inScene?: boolean;
}) {
  const initial =
    defaultScene && composition.scenes.some((s) => s.id === defaultScene)
      ? defaultScene
      : (composition.scenes[0]?.id ?? "");
  return (
    <ActionForm action={insertIntoSceneAction} className="flex flex-col gap-1.5">
      {(pending) => (
        <>
          <input type="hidden" name="libraryAssetId" value={libraryAssetId} />
          <input type="hidden" name="compositionId" value={composition.id} />
          <input type="hidden" name="revision" value={composition.revision} />
          <div className="flex gap-1.5">
            <Select
              name="sceneId"
              defaultValue={initial}
              aria-label="Scene to insert into"
              className="h-8 min-w-0 flex-1 text-xs"
            >
              {composition.scenes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {composition.sceneImages[s.id] === libraryAssetId ? " (current)" : ""}
                </option>
              ))}
            </Select>
            <SubmitButton pending={pending} variant="accent" ariaLabel="Insert into scene">
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              Insert
            </SubmitButton>
          </div>
          {inScene && <p className="text-xs text-success">Shown in {composition.name}.</p>}
        </>
      )}
    </ActionForm>
  );
}

export function UploadForm({ projectId, onDone }: { projectId?: string; onDone: () => void }) {
  return (
    <ActionForm action={uploadAction} onDone={onDone} className="flex flex-col gap-4">
      {(pending) => (
        <>
          {projectId && <input type="hidden" name="projectId" value={projectId} />}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="upload-file">Image</Label>
            <input
              id="upload-file"
              name="file"
              type="file"
              required
              accept="image/png,image/jpeg,image/webp"
              className="text-sm text-muted file:mr-3 file:rounded-md file:border file:border-border-strong file:bg-surface-raised file:px-3 file:py-1.5 file:text-sm file:text-foreground"
            />
          </div>
          <div className="flex justify-end border-t border-border pt-4">
            <SubmitButton pending={pending} variant="primary" size="md">
              <Upload className="h-4 w-4" aria-hidden="true" />
              {pending ? "Verifying…" : "Upload"}
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
