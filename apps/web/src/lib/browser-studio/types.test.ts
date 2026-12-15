import { describe, expect, it } from "vitest";
import { sanitizeJsonValue, sanitizeStudioText } from "./types";

describe("Browser Studio DB text sanitization", () => {
  it("strips NUL and replaces lone surrogates before jsonb persistence", () => {
    const input = "ok\u0000 text \uD800 end";
    const clean = sanitizeStudioText(input);
    expect(clean).not.toContain("\u0000");
    expect(clean).toBe("ok text \uFFFD end");
    expect(JSON.stringify(clean)).not.toContain("\\u0000");
  });

  it("sanitizes nested file and diagnostics objects without mutating the input", () => {
    const input = { files: { html: "<p>a\u0000</p>", css: "x", js: "y" }, list: ["\uDC00"] };
    const clean = sanitizeJsonValue(input) as { files: { html: string }; list: string[] };
    expect(clean.files.html).toBe("<p>a</p>");
    expect(clean.list[0]).toBe("\uFFFD");
    expect((input.files.html as string)).toContain("\u0000");
  });
});
