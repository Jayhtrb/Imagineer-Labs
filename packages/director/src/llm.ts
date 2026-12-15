import type { z } from "zod";

/**
 * Provider-neutral content parts for multimodal Director messages. Image parts
 * carry raw base64 (no data-URL prefix) plus the image MIME type; the API Hub
 * adapters map them to `image_url` / Anthropic image / Gemini inlineData.
 * Text-only callers can keep passing a plain string.
 */
export type DirectorContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; base64: string };

/**
 * The only thing the Director needs from a model. The web app implements it
 * with API Hub connections (any provider with `chat`); tests and offline demos
 * use `MockDirectorLLM`. Keeps the Director provider-agnostic.
 */
export interface DirectorMessage {
  role: "user" | "assistant";
  /** Plain string keeps existing text-only behaviour; parts enable multimodal requests. */
  content: string | DirectorContentPart[];
}

/**
 * Extracts the text of a Director message (text parts joined by newlines;
 * image parts are ignored). Text-only mock/offline implementations use this so
 * prompt parsing and token estimates keep working with multimodal messages.
 */
export function directorMessageText(content: DirectorMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is Extract<DirectorContentPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

export interface DirectorCompletion {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface DirectorLLM {
  /** Stable id (e.g. connection id + model) and a human label. */
  readonly id: string;
  readonly label: string;
  complete(request: {
    task: string;
    system: string;
    messages: DirectorMessage[];
    temperature?: number;
    maxTokens?: number;
  }): Promise<DirectorCompletion>;
}

export interface Attempt {
  llm: string;
  ok: boolean;
  /** Safe summary of what went wrong. */
  error?: string;
  repaired?: boolean;
  durationMs: number;
}

export interface StructuredResult<T> {
  value: T;
  model: string;
  llm: string;
  attempts: Attempt[];
}

export class DirectorError extends Error {
  constructor(
    message: string,
    readonly attempts: Attempt[] = [],
  ) {
    super(message);
    this.name = "DirectorError";
  }
}

/**
 * Extracts the first JSON object from a model answer: handles ```json fences,
 * leading/trailing prose and nested braces inside strings.
 */
export function extractJson(raw: string): unknown {
  const text = raw.replace(/^\uFEFF/, "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1]!.trim() : text;
  try {
    return JSON.parse(candidate);
  } catch {
    // fall through to brace scanning
  }
  const start = candidate.indexOf("{");
  if (start < 0) throw new SyntaxError("No JSON object found in the model's answer.");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return JSON.parse(candidate.slice(start, i + 1));
  }
  throw new SyntaxError("The model's JSON answer was incomplete.");
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 12)
    .map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 200);
}

/**
 * Asks each model in order until one returns JSON matching `schema`. A model
 * whose JSON doesn't validate gets one repair round with the validation errors
 * before the next model is tried. This is the Director's provider fallback.
 */
export async function runStructured<T>(
  llms: readonly DirectorLLM[],
  request: {
    task: string;
    system: string;
    prompt: string;
    schema: z.ZodType<T>;
    temperature?: number;
    maxTokens?: number;
  },
): Promise<StructuredResult<T>> {
  if (llms.length === 0)
    throw new DirectorError(
      "No AI model is configured. Add a connection in the API Hub or enable the offline director.",
    );
  const attempts: Attempt[] = [];

  for (const llm of llms) {
    const started = performance.now();
    const messages: DirectorMessage[] = [{ role: "user", content: request.prompt }];
    try {
      let completion = await llm.complete({
        task: request.task,
        system: request.system,
        messages,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
      });
      let parsed = parse(completion.text, request.schema);
      let repaired = false;
      if (!parsed.ok) {
        repaired = true;
        completion = await llm.complete({
          task: request.task,
          system: request.system,
          temperature: request.temperature,
          maxTokens: request.maxTokens,
          messages: [
            ...messages,
            { role: "assistant", content: completion.text.slice(0, 20_000) },
            {
              role: "user",
              content: `Your answer did not match the required JSON format:\n${parsed.error}\nReturn the complete corrected JSON object only.`,
            },
          ],
        });
        parsed = parse(completion.text, request.schema);
      }
      if (parsed.ok) {
        attempts.push({
          llm: llm.label,
          ok: true,
          repaired,
          durationMs: Math.round(performance.now() - started),
        });
        return { value: parsed.value, model: completion.model, llm: llm.label, attempts };
      }
      attempts.push({
        llm: llm.label,
        ok: false,
        repaired,
        error: `Invalid output: ${parsed.error.split("\n")[0]}`,
        durationMs: Math.round(performance.now() - started),
      });
    } catch (error) {
      attempts.push({
        llm: llm.label,
        ok: false,
        error: safeError(error),
        durationMs: Math.round(performance.now() - started),
      });
    }
  }
  throw new DirectorError(
    `None of the configured models produced a usable answer (${attempts.map((a) => `${a.llm}: ${a.error}`).join("; ")}).`,
    attempts,
  );
}

function parse<T>(
  text: string,
  schema: z.ZodType<T>,
): { ok: true; value: T } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = extractJson(text);
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
  const result = schema.safeParse(json);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: describeIssues(result.error) };
}
