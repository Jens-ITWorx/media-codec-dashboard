import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = new URL("./operational-acceptance.mjs", import.meta.url);
const revision = "971df2cc305c1b447b4feb255d4e9fda871315c3";

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP test server address");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function runAcceptance(baseUrl, tokenFile, env = {}) {
  const child = spawn(process.execPath, [fileURLToPath(script)], {
    env: {
      ...process.env,
      MFC_BASE_URL: baseUrl,
      MFC_ACCESS_TOKEN_FILE: tokenFile,
      MFC_EXPECTED_REVISION: revision,
      MFC_SMOKE_TIMEOUT_MS: "3000",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { exitCode, stdout, stderr };
}

function respond(res, payload) {
  res.statusCode = 200;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-request-id", "operational-acceptance-test");
  res.end(JSON.stringify(payload));
}

function healthyPayload(path) {
  if (path === "/api/health/ready") return { status: "ready", ready: true };
  if (path === "/api/runtime") return { revision };
  if (path === "/api/operations") {
    return {
      backups: [{ name: "backup.db", valid: true }],
      sync: { running: false, runs: [] },
    };
  }
  if (path === "/api/operations/tdarr") {
    return {
      configured: true,
      reachable: true,
      qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2, missingLibraries: [], error: null },
      nodes: [{ paused: false, workers: 1 }],
      queue: [],
      automation: {
        enabled: true,
        lastError: null,
        storage: { safe: true, availableBytes: 1_000_000_000 },
      },
    };
  }
  return null;
}

async function withToken(run) {
  const directory = await mkdtemp(join(tmpdir(), "mfc-operational-acceptance-"));
  const tokenFile = join(directory, "token");
  await writeFile(tokenFile, "test-only-operational-token\n", { mode: 0o600 });
  try { return await run(tokenFile); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test("operational acceptance uses only GET and proves the exact protected runtime revision", async () => withToken(async (tokenFile) => {
  const methods = [];
  const authorizationByPath = new Map();
  const server = await listen((req, res) => {
    methods.push(req.method);
    authorizationByPath.set(req.url, req.headers.authorization ?? null);
    const payload = healthyPayload(req.url);
    if (!payload) { res.statusCode = 404; res.end(); return; }
    respond(res, payload);
  });
  try {
    const result = await runAcceptance(server.baseUrl, tokenFile, { MFC_REQUIRE_AUTOMATION: "true" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /Operational acceptance passed/i);
    assert.match(result.stdout, new RegExp(revision));
    assert.deepEqual(new Set(methods), new Set(["GET"]));
    assert.equal(methods.length, 4);
    assert.equal(authorizationByPath.get("/api/health/ready"), null);
    assert.equal(authorizationByPath.get("/api/runtime"), "Bearer test-only-operational-token");
    assert.equal(authorizationByPath.get("/api/operations"), "Bearer test-only-operational-token");
    assert.equal(authorizationByPath.get("/api/operations/tdarr"), "Bearer test-only-operational-token");
    assert.equal(result.stdout.includes("test-only-operational-token"), false);
    assert.equal(result.stderr.includes("test-only-operational-token"), false);
  } finally { await server.close(); }
}));

test("operational acceptance rejects a deployed revision mismatch", async () => withToken(async (tokenFile) => {
  const server = await listen((req, res) => {
    const payload = healthyPayload(req.url);
    if (!payload) { res.statusCode = 404; res.end(); return; }
    if (req.url === "/api/runtime") payload.revision = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    respond(res, payload);
  });
  try {
    const result = await runAcceptance(server.baseUrl, tokenFile);
    assert.equal(result.exitCode, 1);
    assert.match(result.stdout, /FAIL runtime revision/);
    assert.match(result.stderr, /Operational acceptance failed/);
  } finally { await server.close(); }
}));

test("operational acceptance treats degraded readiness as not operationally accepted", async () => withToken(async (tokenFile) => {
  const server = await listen((req, res) => {
    const payload = healthyPayload(req.url);
    if (!payload) { res.statusCode = 404; res.end(); return; }
    if (req.url === "/api/health/ready") payload.status = "degraded";
    respond(res, payload);
  });
  try {
    const result = await runAcceptance(server.baseUrl, tokenFile);
    assert.equal(result.exitCode, 1);
    assert.match(result.stdout, /FAIL runtime ready: status=degraded/);
  } finally { await server.close(); }
}));

test("operational acceptance blocks stale or unknown active queue ownership", async () => withToken(async (tokenFile) => {
  const server = await listen((req, res) => {
    const payload = healthyPayload(req.url);
    if (!payload) { res.statusCode = 404; res.end(); return; }
    if (req.url === "/api/operations/tdarr") {
      payload.queue = [{
        status: "unknown",
        submittedAt: "2020-01-01T00:00:00.000Z",
        lastCheckedAt: "2020-01-01T00:00:00.000Z",
      }];
    }
    respond(res, payload);
  });
  try {
    const result = await runAcceptance(server.baseUrl, tokenFile);
    assert.equal(result.exitCode, 1);
    assert.match(result.stdout, /FAIL no unknown queue ownership/);
    assert.match(result.stdout, /FAIL no stale queue ownership/);
  } finally { await server.close(); }
}));

test("operational acceptance requires a verified recovery point and safe measured storage when automation runs", async () => withToken(async (tokenFile) => {
  const server = await listen((req, res) => {
    const payload = healthyPayload(req.url);
    if (!payload) { res.statusCode = 404; res.end(); return; }
    if (req.url === "/api/operations") payload.backups = [];
    if (req.url === "/api/operations/tdarr") payload.automation.storage = { safe: false, availableBytes: null };
    respond(res, payload);
  });
  try {
    const result = await runAcceptance(server.baseUrl, tokenFile);
    assert.equal(result.exitCode, 1);
    assert.match(result.stdout, /FAIL verified recovery point/);
    assert.match(result.stdout, /FAIL destination storage measured safe/);
  } finally { await server.close(); }
}));
