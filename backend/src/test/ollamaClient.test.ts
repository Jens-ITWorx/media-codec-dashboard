import { describe, expect, it, vi } from "vitest";

import { createOllamaClient } from "../integrations/ollamaClient";

function tagsResponse() {
  return new Response(JSON.stringify({ models: [{ name: "model:latest" }] }), { status: 200 });
}

describe("Ollama status", () => {
  it("shares one probe between concurrent callers and reuses it for a minute", async () => {
    let clock = 0;
    const fetchImpl = vi.fn(async () => tagsResponse()) as unknown as typeof fetch;
    const client = createOllamaClient({ baseUrl: "http://ollama:11434/", model: "model:latest", timeoutMs: 60_000, fetchImpl, now: () => clock });

    const [first, second] = await Promise.all([client.status(), client.status()]);
    expect(first).toMatchObject({ reachable: true, modelAvailable: true });
    expect(second).toBe(first);
    clock = 59_999;
    await client.status();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock = 60_000;
    await client.status();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("gives up on an unreachable host after two seconds and remembers it", async () => {
    let signal: AbortSignal | undefined;
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal?.reason)));
    }) as unknown as typeof fetch;
    const client = createOllamaClient({ baseUrl: "http://ollama:11434", model: "model:latest", timeoutMs: 60_000, fetchImpl, now: () => 0 });

    const started = Date.now();
    const status = await client.status();
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(status).toMatchObject({ reachable: false, modelAvailable: false });
    await client.status();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
