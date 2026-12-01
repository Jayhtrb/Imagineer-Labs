import {
  assertComposition,
  createDemoComposition,
  type CompositionInput,
} from "@imagineer/video-core";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CompositionFrame } from "./composition";
import { shapePerimeter, svgId } from "./geometry";
import { formatTimecode, Player } from "./player";
import { renderFrameToSvg } from "./server";

function comp(overrides: Partial<CompositionInput> = {}) {
  return assertComposition({
    schemaVersion: 1,
    name: "Test",
    width: 320,
    height: 180,
    fps: 10,
    subtitles: [{ startFrame: 0, endFrame: 5, text: "Caption one" }],
    scenes: [
      {
        id: "s1",
        durationInFrames: 10,
        background: {
          type: "linear",
          angle: 90,
          stops: [
            { offset: 0, color: "#000000" },
            { offset: 1, color: "#ffffff" },
          ],
        },
        layers: [
          { id: "title", type: "text", text: "Hello\nWorld", x: 160, y: 90, from: 2 },
          {
            id: "box",
            type: "shape",
            shape: "rect",
            width: 40,
            height: 20,
            stroke: "#ff6b1a",
            strokeWidth: 2,
            drawFrames: 4,
          },
        ],
      },
      {
        id: "s2",
        durationInFrames: 10,
        transitionIn: { type: "wipe", durationInFrames: 4, direction: "right" },
        layers: [],
      },
    ],
    ...overrides,
  });
}

describe("CompositionFrame", () => {
  it("renders a standalone SVG with layers appearing on time", () => {
    const c = comp();
    const { container, rerender } = render(<CompositionFrame composition={c} frame={1} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 320 180");
    expect(container.querySelector('[data-layer="title"]')).toBeNull();
    expect(container.querySelector('[data-layer="box"]')).not.toBeNull();

    rerender(<CompositionFrame composition={c} frame={3} />);
    expect(container.querySelectorAll('[data-layer="title"] tspan')).toHaveLength(2);
    expect(screen.getByText("Caption one")).toBeInTheDocument();

    rerender(<CompositionFrame composition={c} frame={7} />);
    expect(screen.queryByText("Caption one")).toBeNull();
  });

  it("renders both scenes with a clip during a wipe", () => {
    const { container } = render(<CompositionFrame composition={comp()} frame={7} />);
    const scenes = [...container.querySelectorAll("[data-scene]")].map((el) =>
      el.getAttribute("data-scene"),
    );
    expect(scenes).toEqual(["s1", "s2"]);
    expect(container.querySelector('[data-scene="s2"]')!.getAttribute("clip-path")).toMatch(
      /^url\(#/,
    );
  });

  it("animates stroke drawing with a dash offset", () => {
    const { container } = render(<CompositionFrame composition={comp()} frame={0} />);
    const rect = container.querySelector('[data-layer="box"] rect')!;
    expect(rect.getAttribute("stroke-dasharray")).toBe("120 120");
    expect(Number(rect.getAttribute("stroke-dashoffset"))).toBeGreaterThan(100);
  });

  it("produces unique gradient ids across frames rendered on one page", () => {
    const { container } = render(
      <>
        <CompositionFrame composition={comp()} frame={0} idPrefix="a" />
        <CompositionFrame composition={comp()} frame={0} idPrefix="b" />
      </>,
    );
    const ids = [...container.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("server-renders the demo to a self-contained SVG document", () => {
    const svg = renderFrameToSvg(assertComposition(createDemoComposition()), 120);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain("Shapes &amp; motion");
    expect(svg).not.toMatch(/<script|on[a-z]+=/i);
  });
});

describe("helpers", () => {
  it("computes outline lengths and safe ids", () => {
    const base = {
      id: "x",
      type: "shape" as const,
      from: 0,
      x: 0,
      y: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      rotation: 0,
      scale: 1,
      opacity: 1,
      blur: 0,
      animations: [],
      fill: "#000",
      strokeWidth: 0,
      cornerRadius: 0,
      width: 0,
      height: 0,
    };
    expect(shapePerimeter({ ...base, shape: "rect" }, 10, 20)).toBe(60);
    expect(shapePerimeter({ ...base, shape: "line" }, 3, 4)).toBe(5);
    expect(shapePerimeter({ ...base, shape: "ellipse" }, 10, 10)).toBeCloseTo(Math.PI * 10);
    expect(svgId("a b", "c:d")).toBe("a_b-c_d");
  });

  it("formats timecodes", () => {
    expect(formatTimecode(0, 30)).toBe("00:00.0");
    expect(formatTimecode(95, 30)).toBe("00:03.2");
    expect(formatTimecode(1800, 30)).toBe("01:00.0");
  });
});

describe("Player", () => {
  it("seeks with the slider and the keyboard", () => {
    render(<Player composition={comp()} />);
    const slider = screen.getByRole("slider", { name: "Seek" });
    fireEvent.change(slider, { target: { value: "7" } });
    expect(slider).toHaveValue("7");
    fireEvent.keyDown(slider.closest('[role="region"]')!, { key: "ArrowRight" });
    expect(slider).toHaveValue("8");
    fireEvent.keyDown(slider.closest('[role="region"]')!, { key: "ArrowLeft", shiftKey: true });
    expect(slider).toHaveValue("0");
  });

  it("plays in real time and stops at the end", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    render(<Player composition={comp()} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Play" })[0]!);
    act(() => vi.advanceTimersByTime(500));
    const value = Number((screen.getByRole("slider", { name: "Seek" }) as HTMLInputElement).value);
    expect(value).toBeGreaterThanOrEqual(4);
    expect(value).toBeLessThanOrEqual(6);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("slider", { name: "Seek" })).toHaveValue("15");
    expect(screen.getAllByRole("button", { name: "Play" }).length).toBeGreaterThan(0);
    vi.useRealTimers();
  });
});

describe("Player hydration", () => {
  it("renders identical markup on the server for compositions with audio", async () => {
    const { renderToString } = await import("react-dom/server");
    const withAudio = comp({
      assets: { tone: { kind: "synth", durationSeconds: 1, notes: [] } },
      audio: [{ id: "tone", assetId: "tone" }],
    });
    const html = renderToString(<Player composition={withAudio} />);
    // Controls are decided from the composition, not from client-only sources.
    expect(html).toContain('aria-label="Mute"');
    expect(html).not.toContain("<audio");
  });
});
