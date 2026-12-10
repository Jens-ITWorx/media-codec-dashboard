const assert = require("node:assert/strict");
const test = require("node:test");

const reportFailure = require("./report-failure");

test("post-replacement failure retains the original source generation and pending run", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const sent = [];
  const context = {
    module: { exports: {} }, URL,
    require: name => name === "fs" ? {
      promises: { stat: async () => ({ size: 900, mtimeMs: 1234 }) },
      readFileSync: file => file.endsWith("url") ? "http://example.test/hook" : "synthetic-secret",
    } : require(name),
    capture: async (_url, _secret, body) => sent.push(JSON.parse(body)),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "report-failure.js"), "utf8") + "\npostJsonWithRetry = capture;", context);
  const result = await context.module.exports({
    originalLibraryFile: { _id: "/library/movie.mkv" }, inputFileObj: {},
    variables: { user: {
      media_fidelity_pending_result: JSON.stringify({ externalRunId: "verified-run", sourceSizeBytes: 1000 }),
      media_fidelity_failure_code: "replacement-confirmation-failed",
      media_fidelity_failure_retryable: "false",
    } }, jobLog: () => {},
  });
  assert.equal(result.outputNumber, 1);
  assert.equal(sent[0].externalRunId, "verified-run");
  assert.equal(sent[0].sourceSizeBytes, 1000);
  assert.equal(sent[0].failureRetryable, false);
});

test("failure run ids are stable for the same source generation and reason", () => {
  const source = { mtimeMs: 1_725_000_000_000, size: 8_000_000_000 };
  const first = reportFailure.createFailureRunId("/media/films/Source.mkv", source, "quality-sample-failed");
  const second = reportFailure.createFailureRunId("/media/films/Source.mkv", source, "quality-sample-failed");

  assert.equal(first, second);
  assert.notEqual(first, reportFailure.createFailureRunId("/media/films/Source.mkv", { ...source, size: source.size + 1 }, "quality-sample-failed"));
  assert.notEqual(first, reportFailure.createFailureRunId("/media/films/Source.mkv", source, "hdr-or-stream-validation-failed"));
});
