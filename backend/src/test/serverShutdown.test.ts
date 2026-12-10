import { once } from "node:events";
import { request as httpRequest } from "node:http";

import { describe, expect, it, vi } from "vitest";

import { createServerRuntime } from "../server";

function createDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });

  return {
    promise,
    resolve: () => resolvePromise?.(),
  };
}

function createRuntimeWithBlockedSonarrSync(gate: Promise<void>, started: () => void) {
  return createServerRuntime({
    env: {
      PORT: "4000",
      SQLITE_PATH: ":memory:",
      SONARR_URL: "http://sonarr.test",
      SONARR_API_KEY_FILE: "sonarr-key",
      RADARR_URL: "http://radarr.test",
      RADARR_API_KEY_FILE: "radarr-key",
      FULL_RESYNC_INTERVAL_MS: "60000",
      FRONTEND_POLL_MS: "30000",
    },
    readSecretFileImpl: () => "secret",
    sonarrClientFactory: () => ({
      async listMedia() {
        started();
        await gate;
        return [];
      },
    }),
    radarrClientFactory: () => ({
      listMedia: async () => [],
    }),
  });
}

describe("server runtime shutdown", () => {
  it("lets an active HTTP request enqueue work before sealing and draining the coordinator", async () => {
    const syncGate = createDeferred();
    const syncStarted = vi.fn();
    const runtime = createRuntimeWithBlockedSonarrSync(syncGate.promise, syncStarted);
    const server = runtime.listen(0);
    await once(server, "listening");
    const address = server.address();

    if (!address || typeof address === "string") {
      throw new Error("Expected the test server to expose a TCP address");
    }

    let resolveResponse!: (status: number) => void;
    let rejectResponse!: (error: Error) => void;
    const responseStatus = new Promise<number>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });
    const activeRequest = httpRequest({
      hostname: "127.0.0.1",
      port: address.port,
      path: "/api/operations/sync",
      method: "POST",
      headers: {
        "connection": "close",
        "content-length": "2",
        "content-type": "application/json",
      },
    }, (response) => {
      response.resume();
      response.once("end", () => resolveResponse(response.statusCode ?? 0));
    });
    activeRequest.once("error", rejectResponse);
    activeRequest.flushHeaders();
    activeRequest.write("{");

    await once(server, "request");
    let shutdownSettled = false;
    const shutdown = runtime.shutdown({ timeoutMs: 1_000 }).then((result) => {
      shutdownSettled = true;
      return result;
    });
    activeRequest.end("}");

    await expect(responseStatus).resolves.toBe(202);
    await vi.waitFor(() => {
      expect(syncStarted).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);

    syncGate.resolve();
    await expect(shutdown).resolves.toEqual({ timedOut: false });
  });

  it("stops accepting HTTP connections and drains accepted sync work before closing", async () => {
    const gate = createDeferred();
    const syncStarted = vi.fn();
    const runtime = createRuntimeWithBlockedSonarrSync(gate.promise, syncStarted);
    const server = runtime.listen(0);
    await once(server, "listening");

    const sync = runtime.runStartupSync();
    await vi.waitFor(() => {
      expect(syncStarted).toHaveBeenCalledTimes(1);
    });

    let shutdownSettled = false;
    const shutdown = runtime.shutdown({ timeoutMs: 1_000 }).then((result) => {
      shutdownSettled = true;
      return result;
    });

    expect(server.listening).toBe(false);
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);

    gate.resolve();
    await sync;

    await expect(shutdown).resolves.toEqual({ timedOut: false });
  });

  it("force-closes the database after the shutdown deadline while stuck work unwinds", async () => {
    const gate = createDeferred();
    const syncStarted = vi.fn();
    const runtime = createRuntimeWithBlockedSonarrSync(gate.promise, syncStarted);
    const sync = runtime.runStartupSync();
    await vi.waitFor(() => {
      expect(syncStarted).toHaveBeenCalledTimes(1);
    });

    await expect(runtime.shutdown({ timeoutMs: 5 })).resolves.toEqual({
      timedOut: true,
    });

    gate.resolve();
    // The bounded fallback deliberately closes SQLite at the deadline. Work
    // that ignored the deadline can no longer persist and must fail closed.
    await expect(sync).rejects.toThrow();
  });
});
