import "server-only";

import {
  AssistantInputError,
  MockCodeAssistantLLM,
  parseScopeKey,
  proposeChange,
  validateUntrustedComposition,
  parseUntrustedJson,
  type Proposal,
} from "@imagineer/code-mode";
import { DirectorError } from "@imagineer/director";
import { buildModelChain, type Deps } from "@/lib/director/service";
import { getComposition, VideoError, type DB } from "@/lib/video/service";

/**
 * Code Mode server logic. The server never executes user or model code: it
 * only builds model prompts from *data*, validates the model's JSON with the
 * Video Engine schema and hands a proposal back for the user to review.
 */

export class CodeModeError extends Error {
  constructor(
    message: string,
    readonly code: "invalid" | "not_found" | "models" | "unknown",
    readonly details?: string[],
  ) {
    super(message);
    this.name = "CodeModeError";
  }
}

/** What the browser receives: everything needed to review and apply, nothing else. */
export interface ProposalView {
  instruction: string;
  summary: string;
  scopeKey: string;
  beforeText: string;
  afterText: string;
  /** The full proposed composition as JSON (validated). */
  compositionJson: string;
  changes: Proposal["changes"];
  warnings: Proposal["warnings"];
  operations: number;
  model: string;
  llm: string;
  fallbacks: { llm: string; error?: string }[];
}

/**
 * Proposes an edit of the user's current draft. `draftJson` is the draft the
 * user is looking at (it may be unsaved); it is treated as untrusted input.
 */
export async function proposeCodeChange(
  db: DB,
  input: {
    workspaceId: string;
    compositionId: string;
    draftJson: string;
    scopeKey: string;
    instruction: string;
  },
  deps: Deps = {},
): Promise<ProposalView> {
  // The caller must be able to read the composition (RLS) — the draft itself
  // never touches the database here.
  const record = await getComposition(db, input.compositionId);
  if (!record || record.workspaceId !== input.workspaceId)
    throw new CodeModeError("That composition no longer exists.", "not_found");

  const parsed = parseUntrustedJson(input.draftJson);
  if (!parsed.ok) throw new CodeModeError(parsed.error.message, "invalid");
  const draft = validateUntrustedComposition(parsed.value);
  if (!draft.ok)
    throw new CodeModeError(
      "Fix the errors in your draft before asking the assistant.",
      "invalid",
      draft.errors.slice(0, 10),
    );

  const scope = parseScopeKey(input.scopeKey);
  const llms = await buildModelChain(db, input.workspaceId, deps, {
    mock: () => new MockCodeAssistantLLM(),
  });
  try {
    const proposal = await proposeChange(llms, {
      base: draft.composition,
      scope,
      instruction: input.instruction,
    });
    return {
      instruction: proposal.instruction,
      summary: proposal.summary,
      scopeKey: input.scopeKey,
      beforeText: proposal.beforeText,
      afterText: proposal.afterText,
      compositionJson: JSON.stringify(proposal.composition),
      changes: proposal.changes.slice(0, 100),
      warnings: proposal.warnings,
      operations: proposal.operations.length,
      model: proposal.model,
      llm: proposal.llm,
      fallbacks: proposal.attempts
        .filter((a) => !a.ok)
        .map((a) => ({ llm: a.llm, error: a.error })),
    };
  } catch (error) {
    if (error instanceof AssistantInputError) throw new CodeModeError(error.message, "invalid");
    if (error instanceof DirectorError) {
      throw new CodeModeError(
        llms.length
          ? "None of the AI models produced a valid change. Try rephrasing, or check the model settings in the AI Director."
          : "No AI model is configured. Connect a provider in the API Hub.",
        "models",
        error.attempts.map((a) => `${a.llm}: ${a.error ?? "failed"}`),
      );
    }
    if (error instanceof VideoError) throw error;
    throw error;
  }
}
