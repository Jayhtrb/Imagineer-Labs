import { describe, expect, it } from "vitest";
import { buildConnectorArgs, buildSceneVisualPrompt } from "./connector-args";

const context = {
  idea: "A reel about focus",
  sceneId: "scene-2",
  sceneName: "Hook",
  prompt: "A cinematic dark studio with a glowing phone.",
  index: 2,
  width: 1080,
  height: 1920,
};

describe("buildConnectorArgs", () => {
  it("substitutes placeholders in nested strings and preserves other values", () => {
    const args = buildConnectorArgs(
      {
        prompt: "{{prompt}}",
        scene: "{{scene}} (#{{scene_index}})",
        meta: { id: "{{scene_id}}", size: "{{width}}x{{height}}", seed: 42 },
        tags: ["{{idea}}"],
      },
      context,
    );
    expect(args).toEqual({
      prompt: context.prompt,
      scene: "Hook (#2)",
      meta: { id: "scene-2", size: "1080x1920", seed: 42 },
      tags: ["A reel about focus"],
    });
  });

  it("falls back to the prompt argument when no template is configured", () => {
    expect(buildConnectorArgs(null, context)).toEqual({ prompt: context.prompt });
    expect(buildConnectorArgs({}, context)).toEqual({ prompt: context.prompt });
  });

  it("leaves unknown placeholders untouched", () => {
    const args = buildConnectorArgs({ value: "{{unknown}}" }, context);
    expect(args).toEqual({ value: "{{unknown}}" });
  });
});

describe("buildSceneVisualPrompt", () => {
  it("combines the idea, scene name and on-screen text", () => {
    const prompt = buildSceneVisualPrompt({
      idea: "A reel about focus",
      sceneName: "Hook",
      texts: ["Your brain is lying", "Focus is a skill"],
      width: 1080,
      height: 1920,
    });
    expect(prompt).toContain("A reel about focus");
    expect(prompt).toContain("Hook");
    expect(prompt).toContain("1080x1920");
    expect(prompt.length).toBeLessThanOrEqual(2000);
  });
});
