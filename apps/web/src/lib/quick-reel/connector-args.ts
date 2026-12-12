/**
 * Connector argument templating for the Quick Reel visual stage.
 *
 * A reel can pick an MCP connector tool that renders each scene's visual (for
 * example a Blender MCP render tool). The tool arguments are a JSON template
 * whose string values may contain placeholders:
 *
 *   {{scene}}        scene name
 *   {{scene_id}}     stable scene id
 *   {{scene_index}}  0-based scene index
 *   {{prompt}}       generated per-scene visual prompt
 *   {{idea}}         the reel idea
 *   {{width}}        composition width
 *   {{height}}       composition height
 *
 * With no template, `{ "prompt": "{{prompt}}" }` is sent, which is the most
 * common shape for image-producing tools.
 */

export type ConnectorArgVars = Record<string, string>;

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

export function substituteConnectorArgs(value: unknown, vars: ConnectorArgVars): unknown {
  if (typeof value === "string") {
    return value.replace(PLACEHOLDER, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? vars[name]! : match,
    );
  }
  if (Array.isArray(value)) return value.map((item) => substituteConnectorArgs(item, vars));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        substituteConnectorArgs(item, vars),
      ]),
    );
  }
  return value;
}

export interface ConnectorSceneContext {
  idea: string;
  sceneId: string;
  sceneName: string;
  prompt: string;
  index: number;
  width: number;
  height: number;
}

export function buildConnectorArgs(
  template: Record<string, unknown> | null | undefined,
  context: ConnectorSceneContext,
): Record<string, unknown> {
  const vars: ConnectorArgVars = {
    scene: context.sceneName,
    scene_id: context.sceneId,
    scene_index: String(context.index),
    prompt: context.prompt,
    idea: context.idea,
    width: String(context.width),
    height: String(context.height),
  };
  const hasTemplate =
    template !== null && template !== undefined && Object.keys(template).length > 0;
  const source = hasTemplate ? template : { prompt: "{{prompt}}" };
  const substituted = substituteConnectorArgs(source, vars);
  if (!substituted || typeof substituted !== "object" || Array.isArray(substituted)) {
    return { prompt: context.prompt };
  }
  return substituted as Record<string, unknown>;
}

/** Builds the per-scene prompt used by connector tools (and as a fallback). */
export function buildSceneVisualPrompt(input: {
  idea: string;
  sceneName: string;
  texts: string[];
  width: number;
  height: number;
}): string {
  const subject = [input.sceneName, ...input.texts]
    .map((value) => value.trim())
    .filter(Boolean)
    .join(" — ");
  const prompt = `${input.idea}. Scene: ${subject}. ${input.width}x${input.height}, cinematic, no on-screen text.`;
  return prompt.slice(0, 2000);
}
