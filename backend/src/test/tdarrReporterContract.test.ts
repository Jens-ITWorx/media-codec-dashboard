import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { tdarrQualityResultSchema } from "../routes/qualityControl";

const reporter = createRequire(__filename)("../../../tools/tdarr-quality-reporter/report-preserved.js") as {
  createOutputSizeEvidence: (source: number, output: number | null) => unknown;
};

describe("Tdarr reporter wire contract", () => {
  it.each([900, null])("accepts real size evidence including partial measurement (%s)", (output) => {
    const evidence = reporter.createOutputSizeEvidence(1000, output);
    const parsed = tdarrQualityResultSchema.parse({
      externalRunId: "synthetic:size", sourcePath: "/synthetic/movie.mkv", state: "failed",
      preservationReason: "quality-size-tradeoff", preservationEvidence: evidence,
    });
    expect(parsed.preservationEvidence).toEqual(evidence);
  });
});
