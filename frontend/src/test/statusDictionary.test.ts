import { describe, expect, it } from "vitest";

import { getPreservationReasonLabel, getWorkflowStateLabel, WORKFLOW_STATE_META } from "../lib/statusDictionary";

describe("workflow status dictionary", () => {
  it("keeps every persisted workflow state user-readable", () => {
    expect(Object.keys(WORKFLOW_STATE_META)).toHaveLength(10);
    expect(getWorkflowStateLabel("ready-to-encode")).toBe("Klaar");
    expect(WORKFLOW_STATE_META.verified.description).toMatch(/objectief bewezen/);
  });
});

describe("preservation reason wording", () => {
  it("gives every reason code one long and one short label, and passes unknown keys through", () => {
    for (const code of ["quality-size-tradeoff", "dynamic-hdr-protected", "ambiguous-hdr-metadata", "legacy-unspecified"]) {
      expect(getPreservationReasonLabel(code)).not.toBe(code);
      expect(getPreservationReasonLabel(code, "short").length).toBeLessThan(getPreservationReasonLabel(code).length);
    }
    expect(getPreservationReasonLabel("dynamic-hdr-protected")).toBe("Dolby Vision/HDR10+ is bewust beschermd");
    expect(getPreservationReasonLabel("nieuw-onbekend", "short")).toBe("nieuw-onbekend");
  });
});
