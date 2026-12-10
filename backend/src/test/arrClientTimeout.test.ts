import { describe, expect, it } from "vitest";

import { createRadarrClient } from "../integrations/radarrClient";
import { createSonarrClient } from "../integrations/sonarrClient";

// Headers arrive, then the body never finishes; like real fetch, reading it
// only ends when the request signal aborts.
function stalledBodyFetch() {
  return async (_url: string, init?: { signal?: AbortSignal }) => ({
    ok: true,
    status: 200,
    body: null,
    text: async () => "",
    json: () => new Promise<unknown>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => { reject(new Error("body read aborted")); });
    }),
  });
}

describe("Sonarr and Radarr request timeouts", () => {
  it("abort a Sonarr response whose body stalls", async () => {
    const client = createSonarrClient({ baseUrl: "http://sonarr.test", apiKey: "test-key", fetchImpl: stalledBodyFetch(), timeoutMs: 20 });
    await expect(client.listMedia()).rejects.toThrow("body read aborted");
  }, 2_000);

  it("abort a Radarr response whose body stalls", async () => {
    const client = createRadarrClient({ baseUrl: "http://radarr.test", apiKey: "test-key", fetchImpl: stalledBodyFetch(), timeoutMs: 20 });
    await expect(client.listMedia()).rejects.toThrow("body read aborted");
  }, 2_000);
});
