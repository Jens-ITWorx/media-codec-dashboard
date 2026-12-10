import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

// Fallback errors can reach an operator as a notification message or an API error. They are Dutch;
// this pins the English sentences that were replaced, so they do not come back.
const files = ["src/server.ts", "src/serverRuntimeSupport.ts", "src/services/fullSyncService.ts", "src/services/startupSyncRetry.ts", "src/routes/operations.ts"];
const replaced = [/Unknown full sync error/, /Unknown sync error/, /Full sync failed/, /No quality-approved non-AV1 media items/];

describe("Dutch server fallbacks", () => {
  it.each(files)("%s no longer contains the replaced English fallback errors", (file) => {
    const source = readFileSync(resolve(process.cwd(), file), "utf8");
    for (const phrase of replaced) expect(source).not.toMatch(phrase);
  });
});
