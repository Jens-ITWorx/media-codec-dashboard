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

test("a failed replacement after an approved output is not reported as a quality stop", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const sent = [];
  const logs = [];
  const context = {
    module: { exports: {} }, URL,
    require: name => name === "fs" ? {
      promises: { stat: async () => ({ size: 900, mtimeMs: 1234 }) },
      readFileSync: file => file.endsWith("url") ? "http://example.test/hook" : "synthetic-secret",
    } : require(name),
    capture: async (_url, _secret, body) => sent.push(JSON.parse(body)),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "report-failure.js"), "utf8") + "\npostJsonWithRetry = capture;", context);
  await context.module.exports({
    originalLibraryFile: { _id: "/library/movie.mkv" }, inputFileObj: {}, jobLog: line => logs.push(line),
    variables: { user: { adaptive_vmaf_status: "success", adaptive_validation_status: "success", adaptive_vmaf_reason: "CQ 24",
      media_fidelity_pending_result: JSON.stringify({ externalRunId: "verified-run", sourceSizeBytes: 1000 }) } },
  });
  assert.equal(sent[0].externalRunId, "verified-run");
  assert.equal(sent[0].failureCode, "replacement-failed");
  assert.equal(sent[0].failureRetryable, true);
  assert.match(logs[0], /failure recorded: replacement-failed; De omzetting was goedgekeurd/);
});

test("a flow failure without its own message names its cause, and an absent GPU is not held against the file", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const report = async (user, probe) => {
    const sent = [];
    const logs = [];
    const context = {
      module: { exports: {} }, URL,
      require: name => name === "fs" ? {
        promises: { stat: async () => ({ size: 900, mtimeMs: 1234 }) },
        readFileSync: file => file.endsWith("url") ? "http://example.test/hook" : "synthetic-secret",
      } : name === "child_process" ? { spawnSync: () => probe } : require(name),
      capture: async (_url, _secret, body) => sent.push(JSON.parse(body)),
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "report-failure.js"), "utf8") + "\npostJsonWithRetry = capture;", context);
    const result = await context.module.exports({ originalLibraryFile: { _id: "/library/movie.mkv" }, inputFileObj: {}, variables: { user }, jobLog: line => logs.push(line) });
    return { sent, logs, outputNumber: result.outputNumber };
  };
  const encode = await report({ adaptive_vmaf_status: "success", adaptive_validation_status: "success" }, { status: 0, stderr: "" });
  assert.deepEqual([encode.sent[0].failureCode, encode.sent[0].failureRetryable], ["ffmpeg-encode-failed", true]);
  const corrupt = await report({ adaptive_vmaf_status: "success" }, { status: 1, stderr: "EBML header parsing failed" });
  assert.deepEqual([corrupt.sent[0].failureCode, corrupt.sent[0].failureRetryable], ["source-corrupt", false]);
  // A probe that could not run (timeout under load) says nothing about the source.
  const unknown = await report({ adaptive_vmaf_status: "success" }, { status: null, stderr: "", error: new Error("ETIMEDOUT") });
  assert.deepEqual([unknown.sent[0].failureCode, unknown.sent[0].failureRetryable], ["ffmpeg-encode-failed", true]);
  for (const user of [{ media_fidelity_skip_webhook: "true", media_fidelity_failure_code: "gpu-infra-unavailable" },
    { adaptive_vmaf_status: "error", adaptive_vmaf_reason: "Cannot load libcuda.so.1" }]) {
    const absent = await report(user, { status: 0, stderr: "" });
    assert.equal(absent.sent.length, 0);
    assert.equal(absent.outputNumber, 1);
    assert.match(absent.logs[0], /GPU\/CUDA-infrastructuurfout/);
  }
});

test("failure run ids are stable for the same source generation and reason", () => {
  const source = { mtimeMs: 1_725_000_000_000, size: 8_000_000_000 };
  const first = reportFailure.createFailureRunId("/media/films/Source.mkv", source, "quality-sample-failed");
  const second = reportFailure.createFailureRunId("/media/films/Source.mkv", source, "quality-sample-failed");

  assert.equal(first, second);
  assert.notEqual(first, reportFailure.createFailureRunId("/media/films/Source.mkv", { ...source, size: source.size + 1 }, "quality-sample-failed"));
  assert.notEqual(first, reportFailure.createFailureRunId("/media/films/Source.mkv", source, "hdr-or-stream-validation-failed"));
});
