import { expect, it } from "vitest";
import { projectImportPipeline } from "../domain/importPipeline";
import type { MediaRecord } from "../repositories/mediaRepository";
import type { QualityControlItem } from "../repositories/qualityControlRepository";

const record = { id: 1, path: "/Films/Shared title.mkv", title: "Shared title", lastImportedAt: "2026-10-11T00:00:00Z" } as MediaRecord;
const item = { mediaId: 1, path: record.path, reportItemId: "exact-report", workflowState: "ready-to-encode",
  assessmentRecordedAt: "2026-10-11T00:30:00Z", latestRun: null } as QualityControlItem;

it("does not attach another identity's evidence even when title or path is shared", () => {
  for (const mismatch of [{ ...item, mediaId: 2 }, { ...item, path: "/Films/Other.mkv" }]) {
    expect(projectImportPipeline(record, mismatch)).toMatchObject({ stage: "catalogued", reportItemId: null, receipt: "unknown" });
  }
});
it("does not turn a pre-start failure or existing AV1 into successful processing or verification", () => {
  const failed = { ...item, workflowState: "qc-failed", latestRun: {
    state: "failed", startedAt: null, completedAt: null, updatedAt: "2026-10-11T01:00:00Z", error: "Voorcontrole geweigerd",
  } } as QualityControlItem;
  expect(projectImportPipeline(record, failed)).toMatchObject({ stage: "unknown", label: "Aandacht nodig", reason: "Voorcontrole geweigerd" });
  expect(projectImportPipeline(record, { ...item, workflowState: "av1-existing" })).toMatchObject({ stage: "retained", label: "Al AV1" });
});
it("keeps output awaiting checks distinct from verified and deliberately retained outcomes", () => {
  const completed = { ...item, latestRun: { state: "completed", completedAt: "2026-10-11T02:00:00Z" } } as QualityControlItem;
  expect(projectImportPipeline(record, { ...completed, workflowState: "qc-pending" }).stage).toBe("processed");
  expect(projectImportPipeline(record, { ...completed, workflowState: "verified" }).stage).toBe("checked");
  expect(projectImportPipeline(record, { ...completed, workflowState: "preserved" }).stage).toBe("retained");
});
