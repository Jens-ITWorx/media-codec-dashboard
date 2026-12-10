import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../app";
import { createCodecLabStore } from "../services/codecLabStore";

const accessToken = "codec-lab-test-token";
const example = JSON.parse(readFileSync(join(__dirname, "../../../docs/examples/codec-lab-experiment.example.json"), "utf8"));
const route = "/api/codec-lab/experiments";
let directory: string;

beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "mcd-lab-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function fixture() {
  return createApp({ health: { status: "ready" }, security: { appAccessToken: accessToken }, codecLab: createCodecLabStore(directory) });
}

async function session(app: ReturnType<typeof fixture>) {
  const agent = request.agent(app);
  const login = await agent.post("/api/auth/login").send({ token: accessToken }).expect(200);
  return { agent, csrfToken: login.body.csrfToken as string };
}

describe("Codec Lab experiment import", () => {
  it("requires authentication and a browser CSRF token", async () => {
    const app = fixture();
    await request(app).get(route).expect(401);
    await request(app).post(route).send(example).expect(401);
    const { agent } = await session(app);
    await agent.post(route).send(example).expect(403);
    expect(await readdir(directory)).toEqual([]);
  });

  it("rejects invalid, private, and oversized payloads before persistence", async () => {
    const { agent, csrfToken } = await session(fixture());
    for (const input of [
      { ...example, experimentId: "../escape" },
      { ...example, createdAt: "2026-02-30T00:00:00Z" },
      { ...example, sample: { ...example.sample, sourceUri: "https://172.16.0.1/" } },
      { ...example, encoder: { ...example.encoder, arguments: ["/mnt/user/Movies/private.mkv"] } },
      { ...example, encoder: { ...example.encoder, arguments: ["--input=concat:/private/source"] } },
      { ...example, sample: { ...example.sample, sourceUri: "https://example.org/test#secret" } },
      { ...example, output: { ...example.output, productionPath: "/not-allowed" } },
    ]) {
      await agent.post(route).set("X-CSRF-Token", csrfToken).send(input).expect(400);
    }
    await agent.post(route).set("X-CSRF-Token", csrfToken)
      .send({ ...example, encoder: { ...example.encoder, arguments: Array.from({ length: 75 }, () => "q".repeat(990)) } }).expect(413);
    expect(await readdir(directory)).toEqual([]);
  });

  it("imports once, recognizes reordered retries, and rejects conflicting evidence", async () => {
    const app = fixture();
    const { agent, csrfToken } = await session(app);
    const post = (payload: object) => agent.post(route).set("X-CSRF-Token", csrfToken).send(payload);
    const results = await Promise.all([post(example), post(example)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 201]);
    expect(results[0].body.payloadSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(results[1].body.payloadSha256).toBe(results[0].body.payloadSha256);
    await post(Object.fromEntries(Object.entries(example).reverse())).expect(200);
    await post({ ...example, notes: "Changed evidence" }).expect(409);
    expect(await readdir(directory)).toEqual(["exp-" + example.experimentId + ".json"]);

    const persisted = await session(fixture());
    await persisted.agent.get(route).expect(200, { experiments: [example] });
  });

  it("disables reads and writes without a configured access secret", async () => {
    const app = createApp({ health: { status: "ready" }, codecLab: createCodecLabStore(directory) });
    await request(app).post(route).send(example).expect(403);
    await request(app).get(route).expect(403);
    expect(await readdir(directory)).toEqual([]);
  });

  it("pages the isolated results by stable ID", async () => {
    const store = createCodecLabStore(directory);
    await Promise.all(Array.from({ length: 26 }, (_, index) => store.importExperiment({
      ...example, experimentId: "experiment-" + String(index).padStart(2, "0"),
    })));
    const first = await store.listExperiments();
    expect(first.experiments).toHaveLength(25);
    expect(first.nextOffset).toBe(25);
    const last = await store.listExperiments(first.nextOffset);
    expect(last.experiments.map(item => item.experimentId)).toEqual(["experiment-25"]);
    expect(last.nextOffset).toBeUndefined();
  });

  it("reports a corrupt research file without exposing its contents", async () => {
    await writeFile(join(directory, "exp-" + example.experimentId + ".json"), JSON.stringify({ ...example, notes: "private sentinel", schemaVersion: 9 }));
    const { agent } = await session(fixture());
    const result = await agent.get(route).expect(503);
    expect(JSON.stringify(result.body)).not.toContain("private sentinel");
  });
});
