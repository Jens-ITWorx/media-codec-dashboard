import { describe, expect, it } from "vitest";
import { heroSizes } from "../components/ui/HeroMeter";
import { formatEstimate } from "../lib/formatters";

describe("estimated new size", () => {
  it("gives the figure when it differs from the source", () => {
    expect(formatEstimate(40_000_000_000, 0.52)).toBe("20,8 GB");
  });

  it("says 'ongeveer even groot' when the estimate rounds to the source figure", () => {
    expect(formatEstimate(5_000_000_000, 0.995)).toBe("ongeveer even groot");
  });

  it("never shows '5 GB → ~5 GB' in the hero", () => {
    const sizes = heroSizes({ title: "x", posterUrl: null, bytes: 5_000_000_000, progress: 80, share: 0.995, phase: "Definitieve encode" });
    expect(sizes?.text).toBe("5 GB, ongeveer even groot");
    expect(heroSizes({ title: "x", posterUrl: null, bytes: 40_000_000_000, progress: 80, share: 0.52, phase: "Definitieve encode" })?.text).toBe("40 GB → ~20,8 GB");
  });
});
