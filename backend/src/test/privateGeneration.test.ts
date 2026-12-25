import { createOllamaClient } from "../integrations/ollamaClient";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("routes private input only through the pinned local capability", async () => {
  vi.stubEnv("ITWORX_AI_URL", "http://itworx-ai-gateway:8080");
  vi.stubEnv("ITWORX_AI_TOKEN", "synthetic");
  const mock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: "{}" } }] }));
  vi.stubGlobal("fetch", mock);
  const client = createOllamaClient({ baseUrl: "http://unused", model: "unused", timeoutMs: 2000 });
  await expect(client.analyzeItem("synthetic")).rejects.toThrow();
  const [url, init] = mock.mock.calls[0];
  expect(url).toBe("http://itworx-ai-gateway:8080/v1/chat/completions");
  expect(JSON.parse(String(init.body)).model).toBe("local.text@1");
  expect(init.redirect).toBe("error");
});

it("projects only validated aggregates and keeps small groups private", async () => {
  vi.stubEnv("ITWORX_AI_URL", "http://itworx-ai-gateway:8080");
  vi.stubEnv("ITWORX_AI_TOKEN", "synthetic");
  const mock = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "ok", suggestions: [] }) } }] }));
  vi.stubGlobal("fetch", mock);
  const client = createOllamaClient({ baseUrl: "http://unused", model: "unused", timeoutMs: 2000 });
  const row = {codec:"private", path:"private", samples:5, passRatePercent:90.2, averageSavingPercent:20.9};
  await client.analyzeCorpus("private", [row, {...row, samples:3}, {...row, averageSavingPercent:Infinity}]);
  const payload = JSON.parse(String(mock.mock.calls[0][1].body));
  expect(payload.model).toBe("public.text@1");
  expect(JSON.stringify(payload)).not.toContain("private");
  expect(JSON.parse(payload.messages[1].content)).toEqual({cohorts:[{codec:"other", samples:5, passRatePercent:90, averageSavingPercent:21}]});
  await client.analyzeCorpus("private", [{...row, samples:4}]);
  expect(JSON.parse(String(mock.mock.calls[1][1].body)).model).toBe("local.text@1");
});
