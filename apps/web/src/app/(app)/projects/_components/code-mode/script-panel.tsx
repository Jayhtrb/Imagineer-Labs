"use client";

import {
  assessRisk,
  describeChanges,
  EXAMPLE_SCRIPT,
  formatJson,
  parseUntrustedJson,
  SANDBOX_LIMITS,
  validateUntrustedComposition,
} from "@imagineer/code-mode";
import type { Composition } from "@imagineer/video-core";
import { Play, ShieldCheck } from "lucide-react";
import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { runInSandbox } from "@/lib/code-mode/sandbox-client";
import type { EditorApi } from "./monaco";
import type { ReviewItem } from "./review-panel";

const CodeEditor = dynamic(() => import("./monaco").then((m) => m.CodeEditor), { ssr: false });

/**
 * Transform scripts: JavaScript that edits a *copy* of the draft. It runs only
 * in an isolated browser sandbox (see `runInSandbox`), never on our servers,
 * and its output is validated and reviewed as a diff before it can be applied.
 */
export function ScriptPanel({
  compositionId,
  draft,
  canEdit,
  onProposal,
}: {
  compositionId: string;
  draft: Composition | null;
  canEdit: boolean;
  onProposal: (
    item: ReviewItem,
    apply: { composition: Composition; requestedFrom: Composition },
  ) => void;
}) {
  const [code, setCodeState] = useState(EXAMPLE_SCRIPT);
  // The latest text, even if React hasn't re-rendered since the last keystroke.
  const codeRef = useRef(EXAMPLE_SCRIPT);
  const apiRef = useRef<EditorApi | null>(null);
  const setCode = (value: string) => {
    codeRef.current = value;
    setCodeState(value);
  };
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ error?: string; logs: string[]; ms?: number } | null>(
    null,
  );

  const run = async () => {
    if (!draft) return;
    setRunning(true);
    setResult(null);
    const out = await runInSandbox(
      apiRef.current?.getValue() ?? codeRef.current,
      JSON.stringify(draft),
    );
    setRunning(false);
    if (!out.ok) {
      setResult({ error: out.error, logs: out.logs, ms: out.durationMs });
      return;
    }
    // Sandbox output is untrusted: guard + full schema validation.
    const parsed = parseUntrustedJson(out.output);
    if (!parsed.ok) {
      setResult({
        error: `The script returned unusable data: ${parsed.error.message}`,
        logs: out.logs,
      });
      return;
    }
    const valid = validateUntrustedComposition(parsed.value);
    if (!valid.ok) {
      setResult({
        error: `The script's result isn't a valid composition:\n${valid.errors.slice(0, 8).join("\n")}`,
        logs: out.logs,
      });
      return;
    }
    setResult({ logs: out.logs, ms: out.durationMs });
    onProposal(
      {
        kind: "script",
        title: "Review script result",
        summary: `The script ran in ${out.durationMs} ms in the sandbox. Nothing has changed yet.`,
        beforeLabel: "Draft",
        afterLabel: "After script",
        beforeText: formatJson(draft),
        afterText: formatJson(valid.composition),
        changes: describeChanges(draft, valid.composition),
        warnings: assessRisk(draft, valid.composition),
      },
      { composition: valid.composition, requestedFrom: draft },
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="flex items-start gap-2 border-b border-border px-4 py-2 text-xs text-subtle">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
        Scripts run in an isolated browser sandbox with no network, storage or access to this page —
        never on our servers. Limit {SANDBOX_LIMITS.timeoutMs / 1000}s per run. The result is shown
        as a diff first.
      </p>
      <div className="min-h-[14rem] flex-1">
        <CodeEditor
          path={`file:///${compositionId}.transform.js`}
          language="javascript"
          value={code}
          onChange={setCode}
          onSave={() => void run()}
          onReady={(api) => (apiRef.current = api)}
          ariaLabel="Transform script"
        />
      </div>
      {result && (
        <div
          role={result.error ? "alert" : "status"}
          className="max-h-40 overflow-y-auto border-t border-border px-4 py-2 font-mono text-xs"
        >
          {result.error && <p className="whitespace-pre-wrap text-danger">{result.error}</p>}
          {result.logs.map((line, i) => (
            <p key={i} className="text-graphite-300">
              › {line}
            </p>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2 border-t border-border px-4 py-3">
        <Button size="sm" onClick={() => void run()} disabled={running || !draft || !canEdit}>
          <Play className="h-4 w-4" aria-hidden="true" />
          {running ? "Running…" : "Run in sandbox"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setCode(EXAMPLE_SCRIPT)}>
          Reset example
        </Button>
        {!draft && <span className="text-xs text-warning">Fix the draft&apos;s errors first.</span>}
      </div>
    </div>
  );
}
