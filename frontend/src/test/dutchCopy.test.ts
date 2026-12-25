// @ts-expect-error Vitest executes this source-contract test in Node.
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };
type Entry = { isDirectory(): boolean; name: string };

// English that once stood in user-facing text. Identifiers and enum values ("non-av1", "queued") are not
// matched: every pattern is a phrase as it was shown.
const STRAY_ENGLISH = [
  /non-AV1/, /\b[Ii]edere file\b/, /\bhuidige file\b/, /queued of bezig/, /has an invalid shape/, /AV1 library trend/,
  /Operations (status )?(response is incomplete|unavailable)/, /Action failed/, /Restore (staged|failed)/, /Backlog threshold must/,
  /Notification rules could not/, /Local (queue )?decision/, /Operator decision/, /Quality-approved/, /Processing blocked/,
  /Legacy handoff/, /Opt-in/, /Geen runs/,
  /Synchronization (needs attention|failed)/, /backlog threshold reached/, /sync degraded/, /Episode details failed/,
  /workspace returned no page data/, /workspace request failed/, /Series detail request failed/, /Sign-out failed/, /Settings request failed/,
  /Quality report (request )?failed/, /Ollama analysis failed/,
  // De plank: the toggles in the bar say what they do, in Dutch ("Beweging uit", "Licht uit").
  /"Motion"/, /\bMotion \(M\)/,
];

function sources(directory: string): string[] {
  return (readdirSync(directory, { withFileTypes: true }) as Entry[]).flatMap((entry): string[] => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("Dutch copy", () => {
  it("keeps the English phrases that were replaced out of the application source", () => {
    const found = sources(join(process.cwd(), "src")).flatMap((path) => {
      const text = readFileSync(path, "utf8");
      return STRAY_ENGLISH.filter((pattern) => pattern.test(text)).map((pattern) => `${relative(process.cwd(), path)}: ${pattern.source}`);
    });
    expect(found).toEqual([]);
  });
});
