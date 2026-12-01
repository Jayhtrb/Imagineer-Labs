import { describe, expect, it } from "vitest";
import { formatCompact, formatRelativeTime, formatUsd, startOfMonthUtc } from "./format";

describe("format", () => {
  it("formats currency, keeping precision for tiny amounts", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(12.5)).toBe("$12.50");
    expect(formatUsd(0.0042)).toBe("$0.0042");
  });

  it("formats compact numbers", () => {
    expect(formatCompact(1530)).toBe("1.5K");
  });

  it("formats relative times", () => {
    const now = new Date("2026-12-01T12:00:00Z");
    expect(formatRelativeTime(null, now)).toBe("Never");
    expect(formatRelativeTime("2026-12-01T11:59:50Z", now)).toBe("Just now");
    expect(formatRelativeTime("2026-12-01T11:55:00Z", now)).toBe("5 minutes ago");
    expect(formatRelativeTime("2026-11-30T12:00:00Z", now)).toBe("yesterday");
  });

  it("computes the UTC month start", () => {
    expect(startOfMonthUtc(new Date("2026-12-17T08:00:00Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });
});
