import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = new URL("./read-only-smoke.mjs", import.meta.url);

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

async function runSmoke(env) {
  const child = spawn(process.execPath, [fileURLToPath(script)], {
    env: { ...process.env, MFC_SMOKE_TIMEOUT_MS: "3000", ...env },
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

function jsonOk(res) {
  res.statusCode = 200;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-request-id", "smoke-test-request");
  res.end('{"ok":true}');
}

for (const [name, body, reason] of [
  ["malformed JSON", "{broken", "invalid JSON"],
  ["degraded health", '{"status":"degraded"}', "unhealthy state"],
  ["oversized body", JSON.stringify({ data: "x".repeat(2 * 1024 * 1024) }), "2 MiB limit"],
]) {
  test(`smoke fails closed for ${name} without printing the body`, async () => {
    const server = await listen((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.setHeader("x-request-id", "synthetic");
      res.end(body);
    });
    try {
      const result = await runSmoke({ MFC_BASE_URL: server.baseUrl, MFC_ACCESS_TOKEN_FILE: "" });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stdout.includes(reason), result.stdout);
      assert.equal(result.stdout.includes(body), false);
    } finally { await server.close(); }
  });
}

test("smoke reports body timeouts and continues remaining checks", async () => {
  const server = await listen((_req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-request-id": "synthetic" });
    res.write('{"unfinished":');
  });
  try {
    const result = await runSmoke({ MFC_BASE_URL: server.baseUrl, MFC_ACCESS_TOKEN_FILE: "", MFC_SMOKE_TIMEOUT_MS: "1000" });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /2\/2 checks failed/);
  } finally { await server.close(); }
});

test("public smoke is GET-only and skips authenticated routes without a token", async () => {
  const methods = [];
  const paths = [];
  const server = await listen((req, res) => {
    methods.push(req.method);
    paths.push(req.url);
    if (req.url === "/api/health/live" || req.url === "/api/health") {
      jsonOk(res);
      return;
    }
    res.statusCode = 401;
    res.end();
  });

  try {
    const result = await runSmoke({ MFC_BASE_URL: server.baseUrl, MFC_ACCESS_TOKEN_FILE: "" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /authenticated read-only route checks are skipped/i);
    assert.match(result.stdout, /passed: 2\/2 checks passed/i);
    assert.deepEqual(new Set(methods), new Set(["GET"]));
    assert.deepEqual(paths.sort(), ["/api/health", "/api/health/live"].sort());
  } finally {
    await server.close();
  }
});

test("authenticated smoke uses the file-backed bearer token without printing it", async () => {
  const secret = "test-only-release-smoke-token";
  const seenMethods = [];
  const seenAuthorization = [];
  const directory = await mkdtemp(join(tmpdir(), "mfc-release-smoke-"));
  const tokenFile = join(directory, "token");
  await writeFile(tokenFile, `${secret}\n`, { mode: 0o600 });

  const server = await listen((req, res) => {
    seenMethods.push(req.method);
    if (req.url !== "/api/health/live" && req.url !== "/api/health") {
      seenAuthorization.push(req.headers.authorization ?? null);
      if (req.headers.authorization !== `Bearer ${secret}`) {
        res.statusCode = 401;
        res.end();
        return;
      }
    }
    jsonOk(res);
  });

  try {
    const result = await runSmoke({
      MFC_BASE_URL: server.baseUrl,
      MFC_ACCESS_TOKEN_FILE: tokenFile,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /passed: 8\/8 checks passed/i);
    assert.deepEqual(new Set(seenMethods), new Set(["GET"]));
    assert.equal(seenAuthorization.length, 6);
    assert.ok(seenAuthorization.every((value) => value === `Bearer ${secret}`));
    assert.equal(result.stdout.includes(secret), false);
    assert.equal(result.stderr.includes(secret), false);
  } finally {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
