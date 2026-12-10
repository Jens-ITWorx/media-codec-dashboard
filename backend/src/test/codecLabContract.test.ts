import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const root = join(__dirname, "..", "..", "..");
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8")) as Record<string, unknown>;

describe("Codec Lab results-only contract", () => {
  it("keeps the experiment schema strict and provenance-oriented", () => {
    const schema = readJson("docs/schemas/codec-lab-experiment.schema.json");

    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(expect.arrayContaining([
      "schemaVersion",
      "experimentId",
      "sample",
      "encoder",
      "decoder",
      "output",
      "metrics",
      "environment",
    ]));
  });

  it("ships a synthetic example without production identifiers or paths", () => {
    const example = readJson("docs/examples/codec-lab-experiment.example.json");
    const serialized = JSON.stringify(example);

    expect(example.schemaVersion).toBe(1);
    expect(String(example.experimentId)).toMatch(/^[a-z0-9][a-z0-9._-]{7,127}$/);
    expect(serialized).not.toMatch(/\/mnt\/|\\\\[^"]+\\|api[_-]?key|access[_-]?token|webhook[_-]?secret/i);
    expect(serialized).not.toMatch(/arrMediaId|tdarrJobId|productionPath/i);
    expect(serialized).toContain("synthetic example; not benchmark evidence");
  });
});
