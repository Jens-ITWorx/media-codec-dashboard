import { describe, expect, it } from "vitest";
import { createReportItemCompactor } from "../services/reportItemCompactor";

const makeItem = (id: string) => ({
  id,
  path: `/media/${id}.mkv`,
  codec: "h264",
  decision: { code: "keep", label: "Behouden", blockers: [] as string[], detail: { tier: "web", score: 7 } },
  av1Health: { status: "unknown", reasons: ["no-sample"], percentile: null as number | null },
});

describe("report item compactor", () => {
  it("shares identical nested objects and keeps the content exactly", () => {
    const compact = createReportItemCompactor();
    const first = compact(makeItem("a"));
    const second = compact(makeItem("b"));
    expect(second.decision).toBe(first.decision);
    expect(second.av1Health).toBe(first.av1Health);
    expect(second.decision.detail).toBe(first.decision.detail);
    expect(second).toEqual(makeItem("b"));
    expect(JSON.stringify(second)).toBe(JSON.stringify(makeItem("b")));
    // Top-level items stay distinct and writable.
    expect(second).not.toBe(first);
    expect(Object.isFrozen(second)).toBe(false);
  });

  it("freezes shared objects, so a write cannot leak into other items", () => {
    const compact = createReportItemCompactor();
    const first = compact(makeItem("a"));
    const second = compact(makeItem("b"));
    expect(() => { (first.decision as { label: string }).label = "changed"; }).toThrow(TypeError);
    expect(() => { first.av1Health.reasons.push("x"); }).toThrow(TypeError);
    expect(second.decision.label).toBe("Behouden");
  });

  it("keeps values apart that JSON would merge", () => {
    const compact = createReportItemCompactor();
    const items = [
      compact({ id: "1", nested: { value: 0 } }),
      compact({ id: "2", nested: { value: -0 } }),
      compact({ id: "3", nested: { value: null as number | null } }),
      compact({ id: "4", nested: { value: Number.NaN } }),
      compact({ id: "5", nested: { value: undefined as number | undefined } }),
      compact({ id: "6", nested: {} as { value?: number } }),
      compact({ id: "7", nested: { value: "0" as unknown as number } }),
      compact({ id: "8", nested: { other: 0 } as unknown as { value: number } }),
    ];
    expect(new Set(items.map((item) => item.nested)).size).toBe(items.length);
    expect(Object.is(items[1]!.nested.value, -0)).toBe(true);
    expect("value" in items[4]!.nested).toBe(true);
    expect("value" in items[5]!.nested).toBe(false);
  });

  it("leaves objects that are not plain data as they are", () => {
    const compact = createReportItemCompactor();
    const at = new Date(0);
    const first = compact({ id: "1", stamp: { at } });
    const second = compact({ id: "2", stamp: { at: new Date(0) } });
    expect(first.stamp.at).toBe(at);
    expect(second.stamp).not.toBe(first.stamp);
    expect(Object.isFrozen(first.stamp)).toBe(false);
  });

  it("copes with the same object twice in one item and with already frozen constants", () => {
    const compact = createReportItemCompactor();
    const constant = Object.freeze({ code: "none", tags: Object.freeze(["a"]) });
    const repeated = { label: "x" };
    const first = compact({ id: "1", left: repeated, right: repeated, fixed: constant });
    const second = compact({ id: "2", left: { label: "x" }, right: { label: "x" }, fixed: { code: "none", tags: ["a"] } });
    expect(first.left).toBe(first.right);
    expect(second.left).toBe(first.left);
    expect(second.fixed).toBe(constant);
  });
});
