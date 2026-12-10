import { describe, expect, it } from "vitest";
import { scoreMediaPriority } from "../domain/priorityScoring";

describe("priority scoring", () => {
  it("gives the codec-chance reason in Dutch", () => {
    const { priorityReasons } = scoreMediaPriority({ status: "non-av1" });
    expect(priorityReasons).toContain("Bekende niet-AV1-codec biedt een opslagkans");
    expect(priorityReasons.join(" ")).not.toMatch(/non-AV1/);
  });
});
