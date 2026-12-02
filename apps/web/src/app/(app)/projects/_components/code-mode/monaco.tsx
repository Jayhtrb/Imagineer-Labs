"use client";

import {
  COMPOSITION_SCHEMA_URI,
  compositionJsonSchemas,
  offsetToPosition,
  SCENE_SCHEMA_URI,
  type Diagnostic,
} from "@imagineer/code-mode";
import Editor, {
  DiffEditor,
  loader,
  type BeforeMount,
  type DiffOnMount,
  type OnMount,
} from "@monaco-editor/react";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/**
 * Monaco, served from our own origin (`public/monaco`, copied from the pinned
 * `monaco-editor` package at build time) — no third-party CDN at runtime.
 * Composition JSON gets schema-driven autocomplete and hover docs; error and
 * warning markers come from `analyzeDraft` (the Video Engine's real schema).
 */
loader.config({ paths: { vs: "/monaco/vs" } });

type MonacoApi = Parameters<BeforeMount>[0];
type CodeEditorInstance = Parameters<OnMount>[0];

export interface EditorApi {
  /** The editor's current text (authoritative, even before React re-renders). */
  getValue(): string;
  /** Replaces the whole text as one undoable edit (Ctrl/⌘+Z restores). */
  replaceAll(text: string): void;
  format(): void;
  reveal(offset: number): void;
  focus(): void;
}

let configured = false;
function configure(monaco: MonacoApi) {
  if (configured) return;
  configured = true;
  monaco.editor.defineTheme("imagineer", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "string.key.json", foreground: "c4b5fd" },
      { token: "string.value.json", foreground: "fdba74" },
      { token: "number", foreground: "f5f6f8" },
      { token: "keyword", foreground: "a78bfa" },
      { token: "comment", foreground: "6b7280" },
    ],
    colors: {
      "editor.background": "#0b0c0f",
      "editor.lineHighlightBackground": "#16181d",
      "editorLineNumber.foreground": "#4b5160",
      "editorLineNumber.activeForeground": "#ff8a4c",
      "editorCursor.foreground": "#ff6b1a",
      "editor.selectionBackground": "#8b5cf633",
      "editorGutter.background": "#0b0c0f",
      "diffEditor.insertedTextBackground": "#22c55e22",
      "diffEditor.removedTextBackground": "#ef444422",
    },
  });
  const schemas = compositionJsonSchemas();
  const ns = monaco as unknown as {
    json?: { jsonDefaults: MonacoJsonDefaults };
    languages: { json?: { jsonDefaults: MonacoJsonDefaults } };
  };
  const jsonDefaults = ns.json?.jsonDefaults ?? ns.languages.json?.jsonDefaults;
  // Schemas drive completion and hovers; validation markers are ours (one source of truth).
  jsonDefaults?.setDiagnosticsOptions({
    validate: true,
    allowComments: false,
    trailingCommas: "error",
    enableSchemaRequest: false,
    schemaValidation: "ignore",
    schemaRequest: "ignore",
    schemas: [
      {
        uri: COMPOSITION_SCHEMA_URI,
        fileMatch: ["*.composition.json"],
        schema: schemas.composition,
      },
      { uri: SCENE_SCHEMA_URI, fileMatch: ["*.scene.json"], schema: schemas.scene },
    ],
  });
  const ts =
    (monaco as unknown as { typescript?: MonacoTs; languages: { typescript?: MonacoTs } })
      .typescript ??
    (monaco as unknown as { languages: { typescript?: MonacoTs } }).languages.typescript;
  if (ts) {
    ts.javascriptDefaults.setCompilerOptions({
      target: 99,
      allowNonTsExtensions: true,
      noLib: false,
      lib: ["es2022"],
    });
    // Scripts are function bodies: allow top-level `return`.
    ts.javascriptDefaults.setDiagnosticsOptions({ diagnosticCodesToIgnore: [1108] });
    ts.javascriptDefaults.addExtraLib(SCRIPT_GLOBALS, "file:///imagineer-script-globals.d.ts");
  }
}

interface MonacoJsonDefaults {
  setDiagnosticsOptions(options: Record<string, unknown>): void;
}
interface MonacoTs {
  javascriptDefaults: {
    setCompilerOptions(options: Record<string, unknown>): void;
    setDiagnosticsOptions(options: Record<string, unknown>): void;
    addExtraLib(content: string, path: string): void;
  };
}

const SCRIPT_GLOBALS = `
/** A copy of your current draft. Edit it in place or return a new object. */
declare const composition: any;
declare const helpers: {
  /** Seconds → frames at the composition's fps. */
  frames(seconds: number): number;
  /** Frames → seconds. */
  seconds(frames: number): number;
  clone<T>(value: T): T;
  range(n: number): number[];
  clamp(value: number, min: number, max: number): number;
  lerp(a: number, b: number, t: number): number;
};
declare const console: { log(...args: unknown[]): void };
`;

/** Loads Monaco once; reports failure so callers can fall back to a textarea. */
function useMonacoStatus() {
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(
      () => alive && setStatus((s) => (s === "loading" ? "failed" : s)),
      15000,
    );
    loader
      .init()
      .then(() => alive && setStatus("ready"))
      .catch(() => alive && setStatus("failed"));
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  return status;
}

const loading = (
  <div className="flex h-full items-center justify-center gap-2 text-xs text-subtle">
    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading editor…
  </div>
);

export function CodeEditor({
  path,
  language,
  value,
  onChange,
  diagnostics = [],
  readOnly,
  onSave,
  onReady,
  ariaLabel,
}: {
  /** Model path; `*.composition.json` / `*.scene.json` select the schema. */
  path: string;
  language: "json" | "javascript";
  value: string;
  onChange: (value: string) => void;
  diagnostics?: Diagnostic[];
  readOnly?: boolean;
  onSave?: () => void;
  onReady?: (api: EditorApi) => void;
  ariaLabel: string;
}) {
  const status = useMonacoStatus();
  const editorRef = useRef<CodeEditorInstance | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
  const saveRef = useRef(onSave);
  const changeRef = useRef(onChange);
  const valueRef = useRef(value);
  useEffect(() => {
    saveRef.current = onSave;
    changeRef.current = onChange;
    valueRef.current = value;
  }, [onSave, onChange, value]);

  // Diagnostics → markers.
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monaco || !model || language !== "json") return;
    const text = model.getValue();
    monaco.editor.setModelMarkers(
      model,
      "imagineer",
      diagnostics.map((d) => {
        const start = offsetToPosition(text, d.start);
        const end = offsetToPosition(text, Math.max(d.end, d.start + 1));
        return {
          severity:
            d.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
          message: d.message,
          source: d.source,
          startLineNumber: start.line,
          startColumn: start.column,
          endLineNumber: end.line,
          endColumn: end.column,
        };
      }),
    );
  }, [diagnostics, language, path, status]);

  if (status === "failed") {
    return (
      <div className="flex h-full flex-col">
        <p className="border-b border-border px-3 py-1.5 text-xs text-warning">
          The code editor couldn&apos;t load; using a plain text editor.
        </p>
        <textarea
          aria-label={ariaLabel}
          value={value}
          readOnly={readOnly}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "s") {
              e.preventDefault();
              saveRef.current?.();
            }
          }}
          className="min-h-0 flex-1 resize-none bg-graphite-950 p-3 font-mono text-xs leading-5 text-graphite-100 focus:outline-none"
        />
      </div>
    );
  }

  return (
    <Editor
      path={path}
      language={language}
      value={value}
      theme="imagineer"
      loading={loading}
      beforeMount={configure}
      onMount={(editor, monaco) => {
        editorRef.current = editor;
        monacoRef.current = monaco;
        // Subscribe here rather than via the wrapper's onChange (attached in a
        // later effect) so no edit made right after mount is ever missed.
        const subscription = editor.onDidChangeModelContent(() => {
          changeRef.current(editor.getValue());
        });
        editor.onDidDispose(() => subscription.dispose());
        // The editor exists slightly before onMount runs; report anything typed
        // (or pasted) in that window so React's draft never diverges from it.
        if (editor.getValue() !== valueRef.current) changeRef.current(editor.getValue());
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current?.());
        onReady?.({
          getValue: () => editor.getValue(),
          replaceAll(text) {
            const model = editor.getModel();
            if (!model) return;
            editor.pushUndoStop();
            editor.executeEdits("imagineer", [{ range: model.getFullModelRange(), text }]);
            editor.pushUndoStop();
          },
          format() {
            void editor.getAction("editor.action.formatDocument")?.run();
          },
          reveal(offset) {
            const model = editor.getModel();
            if (!model) return;
            const pos = model.getPositionAt(offset);
            editor.revealPositionInCenter(pos);
            editor.setPosition(pos);
            editor.focus();
          },
          focus() {
            editor.focus();
          },
        });
      }}
      options={{
        readOnly,
        ariaLabel,
        fontSize: 12,
        lineHeight: 19,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        tabSize: 2,
        automaticLayout: true,
        formatOnPaste: true,
        wordWrap: "off",
        renderValidationDecorations: "on",
        quickSuggestions: { strings: true, other: true, comments: false },
        fixedOverflowWidgets: true,
        padding: { top: 8 },
      }}
    />
  );
}

export function CodeDiff({
  original,
  modified,
  language = "json",
  ariaLabel,
}: {
  original: string;
  modified: string;
  language?: "json" | "javascript";
  ariaLabel: string;
}) {
  const status = useMonacoStatus();
  const diffRef = useRef<Parameters<DiffOnMount>[0] | null>(null);
  // Monaco requires the diff editor to drop its models *before* they are
  // disposed; the wrapper's default unmount order trips that, so we own it.
  useEffect(
    () => () => {
      const editor = diffRef.current;
      if (!editor) return;
      const model = editor.getModel();
      editor.setModel(null);
      model?.original.dispose();
      model?.modified.dispose();
    },
    [],
  );
  if (status === "failed") {
    return (
      <div className="grid h-full grid-cols-2 gap-px bg-border text-xs" aria-label={ariaLabel}>
        <pre className="overflow-auto bg-graphite-950 p-3 font-mono text-danger/80">{original}</pre>
        <pre className="overflow-auto bg-graphite-950 p-3 font-mono text-success/90">
          {modified}
        </pre>
      </div>
    );
  }
  return (
    <DiffEditor
      original={original}
      modified={modified}
      language={language}
      theme="imagineer"
      loading={loading}
      beforeMount={configure}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(editor) => {
        diffRef.current = editor;
      }}
      options={{
        readOnly: true,
        originalEditable: false,
        renderSideBySide: true,
        useInlineViewWhenSpaceIsLimited: true,
        minimap: { enabled: false },
        fontSize: 12,
        scrollBeyondLastLine: false,
        automaticLayout: true,
        hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 4 },
        renderOverviewRuler: false,
      }}
    />
  );
}
