const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const test = require("node:test");

const reporters = [
  ["quality", require("./report-quality")],
  ["preserved", require("./report-preserved")],
  ["failure", require("./report-failure")],
];

test("quality reporter records comparison and stream failures as failed outcomes", () => {
  const qualityReporter = reporters[0][1];
  assert.deepEqual(
    qualityReporter.createQualityVerdict("vmaf", 96.9, 97, true, "all streams valid"),
    {
      comparisonPassed: false,
      resultPassed: false,
      state: "failed",
      error: "VMAF 96.900 is below 97",
      failureCode: "quality-threshold-failed",
      failureStage: "Post-encode kwaliteitsvergelijking",
      failureDetail: "VMAF 96.900 < 97",
      failureRetryable: false,
    },
  );
  {
    const verdict = qualityReporter.createQualityVerdict("xpsnr", 44.2, 42, false, "audio=false");
    assert.equal(verdict.state, "failed");
    assert.equal(verdict.failureCode, "post-encode-validation-failed");
    assert.match(verdict.error, /audio=false/);
  }
  assert.equal(qualityReporter.createQualityVerdict("vmaf", 97.1, 97, true, "ok").state, "completed");
});

test("preservation reporter records the active HDR protection policy", () => {
  const preservationReporter = reporters[1][1];
  assert.equal(
    preservationReporter.getPolicyVersion({ adaptive_policy_version: "adaptive-av1-hdr10-protection-v2" }),
    "adaptive-av1-hdr10-protection-v2",
  );
  assert.equal(preservationReporter.getPolicyVersion({}), "adaptive-av1-v1");
});

for (const [name, reporter] of reporters) {
  test(`${name} reporter selects TLS for HTTPS and signs the exact request`, () => {
    const endpoint = new URL("https://dashboard.example.test/api/webhooks/tdarr-quality?source=flow");
    const body = JSON.stringify({ externalRunId: "run-1" });
    const timestamp = "1788080400";
    const nonce = "0123456789abcdef0123456789abcdef";
    const request = reporter.createWebhookRequest(endpoint, "webhook-secret", body, 15000, { timestamp, nonce });

    assert.equal(request.transport, https);
    assert.equal(request.options.path, "/api/webhooks/tdarr-quality?source=flow");
    // The signature proves the secret; the secret itself never travels over the network.
    assert.equal(JSON.stringify(request.options.headers).includes("webhook-secret\""), false);
    assert.equal(request.options.headers["x-media-codec-webhook-timestamp"], timestamp);
    assert.equal(request.options.headers["x-media-codec-webhook-nonce"], nonce);
    const canonical = `${timestamp}\n${nonce}\nPOST\n/api/webhooks/tdarr-quality?source=flow\n`;
    const expected = `sha256=${createHmac("sha256", "webhook-secret").update(canonical).update(body).digest("hex")}`;
    assert.equal(request.options.headers["x-media-codec-webhook-signature"], expected);
  });

  test(`${name} reporter preserves HTTP support and rejects other protocols`, () => {
    assert.equal(
      reporter.createWebhookRequest(new URL("http://dashboard.internal/hook"), "secret", "{}", 1000).transport,
      http,
    );
    assert.throws(
      () => reporter.createWebhookRequest(new URL("ftp://dashboard.internal/hook"), "secret", "{}", 1000),
      /unsupported.*protocol/i,
    );
  });

  test(`${name} reporter retries transient webhook failures with the same body`, async () => {
    let attempts = 0;
    const bodies = [];
    const server = http.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        attempts += 1;
        bodies.push(body);
        response.statusCode = attempts < 3 ? 503 : 204;
        response.end();
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const endpoint = new URL(`http://127.0.0.1:${address.port}/api/webhooks/tdarr-quality`);
    const body = JSON.stringify({ externalRunId: "retry-run" });
    try {
      await reporter.postJsonWithRetry(endpoint, "secret", body, {
        timeoutMs: 1_000,
        maxAttempts: 3,
        delaysMs: [0, 0],
        sleep: async () => {},
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    assert.equal(attempts, 3);
    assert.deepEqual(bodies, [body, body, body]);
  });

  test(`${name} reporter outlasts a restart of the dashboard`, async () => {
    const waits = [];
    // Nothing listens on this port any more, as during a release.
    const server = http.createServer(() => {});
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = new URL(`http://127.0.0.1:${server.address().port}/api/webhooks/tdarr-quality`);
    await new Promise((resolve) => server.close(resolve));
    await assert.rejects(reporter.postJsonWithRetry(endpoint, "secret", "{}", { timeoutMs: 1_000, sleep: async (delayMs) => { waits.push(delayMs); } }));
    assert.ok(waits.reduce((sum, delayMs) => sum + delayMs, 0) >= 120_000, `waited ${waits}`);
  });

  test(`${name} reporter does not hang on a response that is cut off after its status`, { timeout: 10_000 }, async () => {
    let attempts = 0;
    const server = http.createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        attempts += 1;
        response.writeHead(200, { "content-length": "100" });
        response.write("{");
        setTimeout(() => response.destroy(), 20);
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await reporter.postJsonWithRetry(new URL(`http://127.0.0.1:${server.address().port}/hook`), "secret", "{}", { timeoutMs: 1_000, sleep: async () => {} });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    assert.equal(attempts, 1);
  });

  test(`${name} reporter does not retry permanent webhook rejections`, async () => {
    let attempts = 0;
    const server = http.createServer((_request, response) => {
      attempts += 1;
      response.statusCode = 401;
      response.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const endpoint = new URL(`http://127.0.0.1:${address.port}/api/webhooks/tdarr-quality`);
    try {
      await assert.rejects(
        reporter.postJsonWithRetry(endpoint, "secret", "{}", {
          timeoutMs: 1_000,
          maxAttempts: 3,
          delaysMs: [0, 0],
          sleep: async () => {},
        }),
        /HTTP 401/,
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    assert.equal(attempts, 1);
  });
}
