import { z } from "zod";

/**
 * Static capability evaluation for external integrations and content.
 *
 * Nothing here executes, imports, downloads or connects to the artefact under
 * review. It inspects declared metadata only, produces findings for
 * compatibility, security, licensing and operations, and NEVER approves a
 * capability by itself — activation is an explicit human decision.
 */

export const EVALUATION_TARGET_TYPES = ["connector", "skill"] as const;
export type EvaluationTargetType = (typeof EVALUATION_TARGET_TYPES)[number];

export const EVALUATION_STATUSES = ["pending", "approved", "rejected"] as const;
export type EvaluationStatus = (typeof EVALUATION_STATUSES)[number];

export const EVALUATION_CATEGORIES = [
  "compatibility",
  "security",
  "licensing",
  "operations",
] as const;
export type EvaluationCategory = (typeof EVALUATION_CATEGORIES)[number];

export const evaluationFindingSchema = z.object({
  category: z.enum(EVALUATION_CATEGORIES),
  id: z.string().max(80),
  label: z.string().max(160),
  status: z.enum(["pass", "warn", "fail"]),
  detail: z.string().max(600),
});
export type EvaluationFinding = z.infer<typeof evaluationFindingSchema>;

export const evaluationResultSchema = z.object({
  targetType: z.enum(EVALUATION_TARGET_TYPES),
  targetName: z.string().max(160),
  /** Static assessment can only recommend pending review or rejection. */
  recommendedStatus: z.enum(["pending", "rejected"]),
  risk: z.enum(["low", "medium", "high"]),
  findings: z.array(evaluationFindingSchema).max(24),
  summary: z.string().max(600),
  evaluatedAt: z.string(),
});
export type EvaluationResult = z.infer<typeof evaluationResultSchema>;

const ENV_PLACEHOLDER = /^\$\{ENV:[A-Z][A-Z0-9_]*\}$/;
const SECRET_VALUE = /^(sk-|rk-|pk-|ghp_|gho_|github_pat_|xox[baprs]-|AIza|Bearer\s|Basic\s)/i;
const URL_RE = /(https?:\/\/[^\s"'<>]+)/gi;
const INSTRUCTION_OVERRIDE =
  /(ignore\s+(all\s+)?(previous|prior|above)\s+instructions?|system\s+prompt|you\s+are\s+now|disregard\s+(the\s+)?(previous|prior|above)|developer\s+mode)/i;
const SUSPICIOUS_KEYS =
  /(^|_)(exec|execute|command|cmd|shell|script|code|eval|fetch|webhook|url|http|socket)(_|$)/i;
const SHELL_META = /[;&|`$<>]/;
const SHELL_INTERPRETERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "cmd",
  "cmd.exe",
  "powershell",
  "pwsh",
  "csh",
  "tcsh",
]);

function finding(
  category: EvaluationCategory,
  id: string,
  label: string,
  status: EvaluationFinding["status"],
  detail: string,
): EvaluationFinding {
  return { category, id, label, status, detail };
}

function stringifyLeaves(value: unknown, prefix = ""): Array<{ path: string; value: string }> {
  if (typeof value === "string") return [{ path: prefix, value }];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => stringifyLeaves(item, `${prefix}[${index}]`));
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
      stringifyLeaves(item, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [];
}

function hasSecret(value: string): boolean {
  if (ENV_PLACEHOLDER.test(value.trim())) return false;
  return SECRET_VALUE.test(value.trim());
}

export interface ConnectorEvaluationInput {
  name: string;
  kind: "mcp_stdio" | "mcp_http";
  config: Record<string, unknown>;
  tools: Array<{ name: string; description?: string }>;
  status: string;
  enabled: boolean;
}

/**
 * Evaluates an MCP connector (the platform's external integration surface,
 * which may launch an external repository/package). Static inspection only —
 * no process is spawned and no URL is fetched.
 */
export function evaluateConnector(input: ConnectorEvaluationInput): EvaluationResult {
  const findings: EvaluationFinding[] = [];
  const config = input.config ?? {};
  const command = typeof config.command === "string" ? config.command.trim() : "";
  const args = Array.isArray(config.args)
    ? config.args.filter((item): item is string => typeof item === "string")
    : [];
  const url = typeof config.url === "string" ? config.url.trim() : "";
  const headers =
    config.headers && typeof config.headers === "object"
      ? (config.headers as Record<string, unknown>)
      : null;
  const env =
    config.env && typeof config.env === "object" ? (config.env as Record<string, unknown>) : null;

  // Compatibility.
  if (input.kind === "mcp_stdio") {
    if (!command) {
      findings.push(
        finding(
          "compatibility",
          "stdio-command",
          "Stdio command",
          "fail",
          "mcp_stdio requires a command.",
        ),
      );
    } else {
      findings.push(
        finding(
          "compatibility",
          "transport",
          "Transport",
          "pass",
          "mcp_stdio is supported by the render-worker connector runner.",
        ),
      );
    }
    if (config.args !== undefined && !Array.isArray(config.args)) {
      findings.push(
        finding(
          "compatibility",
          "stdio-args",
          "Stdio arguments",
          "fail",
          "args must be an array of strings.",
        ),
      );
    }
  } else {
    let parsed: URL | null = null;
    try {
      parsed = url ? new URL(url) : null;
    } catch {
      parsed = null;
    }
    if (!parsed) {
      findings.push(
        finding(
          "compatibility",
          "http-url",
          "Endpoint URL",
          "fail",
          "mcp_http requires a valid URL.",
        ),
      );
    } else {
      const local = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
      if (parsed.protocol !== "https:" && !local) {
        findings.push(
          finding(
            "compatibility",
            "http-tls",
            "TLS",
            "fail",
            "Remote MCP endpoints must use HTTPS.",
          ),
        );
      } else {
        findings.push(
          finding(
            "compatibility",
            "transport",
            "Transport",
            "pass",
            "mcp_http is supported by the render-worker connector runner.",
          ),
        );
      }
    }
    if (config.headers !== undefined && !headers) {
      findings.push(
        finding("compatibility", "http-headers", "Headers", "fail", "headers must be an object."),
      );
    }
  }
  if (input.tools.length === 0) {
    findings.push(
      finding(
        "compatibility",
        "tools",
        "Tool discovery",
        "fail",
        "No tools were discovered; the integration cannot be selected.",
      ),
    );
  } else {
    const bad = input.tools.filter((tool) => !/^[A-Za-z0-9_.:-]{1,80}$/.test(tool.name));
    findings.push(
      bad.length === 0
        ? finding(
            "compatibility",
            "tools",
            "Tool discovery",
            "pass",
            `${input.tools.length} tool(s) discovered.`,
          )
        : finding(
            "compatibility",
            "tools",
            "Tool discovery",
            "warn",
            `${bad.length} tool name(s) have unusual characters.`,
          ),
    );
  }
  if (input.status === "error") {
    findings.push(
      finding(
        "compatibility",
        "connector-status",
        "Connector status",
        "fail",
        "The connector is in an error state.",
      ),
    );
  } else if (input.status === "untested") {
    findings.push(
      finding(
        "compatibility",
        "connector-status",
        "Connector status",
        "warn",
        "Connector tools have not been discovered yet.",
      ),
    );
  } else {
    findings.push(
      finding(
        "compatibility",
        "connector-status",
        "Connector status",
        "pass",
        `Connector status is ${input.status}.`,
      ),
    );
  }

  // Security — static, high-signal checks.
  if (input.kind === "mcp_stdio") {
    findings.push(
      finding(
        "security",
        "stdio-execution",
        "Local code execution",
        "warn",
        "mcp_stdio launches an external command/package on the worker host with worker privileges. It is untrusted code and must not be activated without explicit admin approval.",
      ),
    );
    const base = command.split(/[\\/]/).pop()?.toLowerCase() ?? "";
    if (SHELL_INTERPRETERS.has(base)) {
      findings.push(
        finding(
          "security",
          "shell-interpreter",
          "Shell interpreter",
          "fail",
          `The command runs a shell interpreter (${base}); this is high risk.`,
        ),
      );
    }
    if (command && SHELL_META.test(command)) {
      findings.push(
        finding(
          "security",
          "command-meta",
          "Command characters",
          "fail",
          "The command contains shell metacharacters.",
        ),
      );
    }
    const metaArgs = args.filter((arg) => SHELL_META.test(arg));
    if (metaArgs.length > 0) {
      findings.push(
        finding(
          "security",
          "args-meta",
          "Argument characters",
          "fail",
          "Arguments contain shell metacharacters.",
        ),
      );
    }
    const envEntries = Object.entries(env ?? {});
    const hardcodedEnv = envEntries.filter(
      ([, value]) => typeof value === "string" && hasSecret(value),
    );
    if (hardcodedEnv.length > 0) {
      findings.push(
        finding(
          "security",
          "secrets-env",
          "Secrets in env",
          "fail",
          "A secret-looking value is stored directly in config env; use ${ENV:NAME} placeholders instead.",
        ),
      );
    }
    const secretArgs = args.filter((arg) => hasSecret(arg));
    if (secretArgs.length > 0) {
      findings.push(
        finding(
          "security",
          "secrets-args",
          "Secrets in arguments",
          "fail",
          "An argument looks like a credential; use ${ENV:NAME} placeholders instead.",
        ),
      );
    }
  } else {
    findings.push(
      finding(
        "security",
        "http-network",
        "Network access",
        "warn",
        "The worker will send MCP requests to the configured endpoint; treat responses as untrusted.",
      ),
    );
  }
  if (headers) {
    const hardcodedHeaders = Object.entries(headers).filter(
      ([key, value]) =>
        typeof value === "string" &&
        hasSecret(value) &&
        /authorization|api[-_]?key|token|cookie|secret/i.test(key),
    );
    if (hardcodedHeaders.length > 0) {
      findings.push(
        finding(
          "security",
          "secrets-headers",
          "Secrets in headers",
          "fail",
          "Authorization/API-key headers contain hardcoded credentials; use ${ENV:NAME} placeholders.",
        ),
      );
    }
  }
  const allStrings = stringifyLeaves(config);
  if (allStrings.some(({ value }) => /^(data:|javascript:)/i.test(value.trim()))) {
    findings.push(
      finding(
        "security",
        "active-content",
        "Active content",
        "warn",
        "Config contains data: or javascript: URIs; review before activation.",
      ),
    );
  }
  findings.push(
    finding(
      "security",
      "untrusted-output",
      "Untrusted output",
      "warn",
      "Tool results are untrusted data; they are stored as assets/output and never executed as code.",
    ),
  );

  // Licensing — connectors have no license metadata today.
  findings.push(
    finding(
      "licensing",
      "connector-license",
      "License metadata",
      "warn",
      "No license metadata is recorded for this integration. Confirm the MCP server/package license and terms before activation.",
    ),
  );

  // Operations.
  const envRefs = allStrings
    .map(({ value }) => {
      const match = /^\$\{ENV:([A-Z][A-Z0-9_]*)\}$/.exec(value.trim());
      return match?.[1] ?? null;
    })
    .filter((value): value is string => Boolean(value));
  if (envRefs.length > 0) {
    findings.push(
      finding(
        "operations",
        "env-vars",
        "Required worker env",
        "warn",
        `The worker must define: ${[...new Set(envRefs)].join(", ")}.`,
      ),
    );
  }
  findings.push(
    finding(
      "operations",
      "worker",
      "Worker availability",
      "warn",
      "Requires a running render worker with connectors enabled; static evaluation cannot verify that.",
    ),
  );
  if (!input.enabled) {
    findings.push(
      finding(
        "operations",
        "enabled",
        "Enabled flag",
        "warn",
        "The connector is disabled; activation requires enabling it.",
      ),
    );
  }

  const failed = findings.some((item) => item.status === "fail");
  const risk = input.kind === "mcp_stdio" || failed ? "high" : "medium";
  const passCount = findings.filter((item) => item.status === "pass").length;
  return {
    targetType: "connector",
    targetName: input.name,
    recommendedStatus: failed ? "rejected" : "pending",
    risk,
    findings,
    summary: failed
      ? "Static checks found blocking issues; the integration must not be activated as configured."
      : `Static checks complete (${passCount} passed, ${findings.length - passCount} warnings). Activation requires explicit admin approval after reviewing the findings.`,
    evaluatedAt: new Date().toISOString(),
  };
}

export interface SkillEvaluationInput {
  name: string;
  kind: string;
  source: "builtin" | "user" | "analysis";
  description?: string | null;
  content: Record<string, unknown>;
}

/** Static evaluation of a skill (prompt-only content, never executed). */
export function evaluateSkill(input: SkillEvaluationInput): EvaluationResult {
  const findings: EvaluationFinding[] = [];
  const allowedKinds = ["hook", "template", "framework", "technique"];
  if (!allowedKinds.includes(input.kind)) {
    findings.push(
      finding(
        "compatibility",
        "skill-kind",
        "Skill kind",
        "fail",
        `Unsupported skill kind "${input.kind}".`,
      ),
    );
  } else {
    findings.push(
      finding(
        "compatibility",
        "skill-kind",
        "Skill kind",
        "pass",
        `Supported skill kind: ${input.kind}.`,
      ),
    );
  }
  const content = input.content ?? {};
  const keyCount = Object.keys(content).length;
  if (keyCount === 0) {
    findings.push(
      finding("compatibility", "skill-content", "Content", "fail", "Skill content is empty."),
    );
  } else {
    findings.push(
      finding("compatibility", "skill-content", "Content", "pass", `${keyCount} content field(s).`),
    );
  }
  let bytes = 0;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(content)).length;
  } catch {
    bytes = 0;
  }
  if (bytes > 200_000) {
    findings.push(
      finding(
        "compatibility",
        "skill-size",
        "Size",
        "fail",
        "Skill content exceeds the 200 KB limit.",
      ),
    );
  } else if (keyCount > 0) {
    findings.push(
      finding("compatibility", "skill-size", "Size", "pass", `${bytes} bytes, within the limit.`),
    );
  }

  // Security — content is prompt guidance only.
  const leaves = stringifyLeaves(content);
  const suspiciousKeys = leaves
    .map(({ path }) => path)
    .filter((path) =>
      SUSPICIOUS_KEYS.test(
        path
          .split(/[.[\]]/)
          .filter(Boolean)
          .pop() ?? "",
      ),
    );
  if (suspiciousKeys.length > 0) {
    findings.push(
      finding(
        "security",
        "exec-like-keys",
        "Executable-looking fields",
        "warn",
        `Fields named like executable settings: ${[...new Set(suspiciousKeys)].slice(0, 6).join(", ")}.`,
      ),
    );
  }
  const urls = leaves.flatMap(({ value }) => value.match(URL_RE) ?? []);
  if (urls.length > 0) {
    findings.push(
      finding(
        "security",
        "external-urls",
        "External URLs",
        "warn",
        `Content references ${[...new Set(urls)].slice(0, 5).join(", ")}; confirm they are safe and relevant.`,
      ),
    );
  }
  if (leaves.some(({ value }) => INSTRUCTION_OVERRIDE.test(value))) {
    findings.push(
      finding(
        "security",
        "instruction-override",
        "Instruction override",
        "fail",
        "Content looks like a prompt-injection attempt (instruction override / system prompt language).",
      ),
    );
  }
  findings.push(
    finding(
      "security",
      "prompt-only",
      "Execution model",
      "pass",
      "Skill content is injected as prompt guidance only and is never executed as code.",
    ),
  );

  // Licensing.
  if (input.source === "builtin") {
    findings.push(
      finding(
        "licensing",
        "skill-license",
        "License",
        "pass",
        "Built-in Imagineer skill, shipped in-repo with the platform.",
      ),
    );
  } else if (input.source === "analysis") {
    findings.push(
      finding(
        "licensing",
        "skill-license",
        "License",
        "warn",
        "Derived from an analysed reference video; confirm rights before reuse.",
      ),
    );
  } else {
    findings.push(
      finding(
        "licensing",
        "skill-license",
        "License",
        "warn",
        "Workspace-provided content; rights/licensing are the workspace's responsibility.",
      ),
    );
  }

  // Operations.
  if (input.source === "builtin") {
    findings.push(
      finding(
        "operations",
        "skill-approval",
        "Activation",
        "pass",
        "Built-in skills are trusted platform content.",
      ),
    );
  } else {
    findings.push(
      finding(
        "operations",
        "skill-approval",
        "Activation",
        "warn",
        "External/workspace skill requires explicit approval before it can be used in capability blueprints.",
      ),
    );
  }

  const failed = findings.some((item) => item.status === "fail");
  const warnings = findings.filter((item) => item.status === "warn").length;
  return {
    targetType: "skill",
    targetName: input.name,
    recommendedStatus: failed ? "rejected" : "pending",
    risk: failed ? "high" : warnings > 0 ? "medium" : "low",
    findings,
    summary: failed
      ? "Static checks found blocking issues; the skill must not be activated as written."
      : `Static checks complete (${warnings} warning(s)). Review the content, then approve or reject it explicitly.`,
    evaluatedAt: new Date().toISOString(),
  };
}
