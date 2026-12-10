"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { createHmac } = require("node:crypto");

const { createWebhookHeaders, parsePreservationReport } = require("./reconstruct-preservation-history");

test("reconstructs an exact quality-size tradeoff from a Tdarr report", () => {
  const report = `
    Adaptieve AV1-analyse: VMAF >= 97, CQ 24-42, 5 x 8s, yuv420p, sdr
    crf 33 VMAF 97.67 predicted video stream size 2.07 GiB (216%) taking 27 minutes
    crf 42 VMAF 93.27 predicted video stream size 1005.81 MiB (103%) taking 27 minutes
    Geen AV1-CQ voldoet tegelijk aan VMAF >= 97 en maximaal 85% van de bronvideostroom.
  `;
  const result = parsePreservationReport(report, "job-42");
  assert.equal(result.preservationReason, "quality-size-tradeoff");
  assert.match(result.preservationDetail, /216%/);
  assert.match(result.preservationDetail, /geen geteste kandidaat/i);
  assert.match(result.preservationDetail, /bewijst niet dat de bron slecht is/i);
  assert.deepEqual(result.preservationEvidence, {
    provenance: "tdarr-job-report", quality: "exact", tdarrJobId: "job-42",
    metric: "vmaf", threshold: 97, cqMin: 24, cqMax: 42, maximumSourcePercent: 85,
    sampleCount: 5, sampleDurationSeconds: 8,
    observations: [
      { cq: 33, score: 97.67, predictedSourcePercent: 216 },
      { cq: 42, score: 93.27, predictedSourcePercent: 103 },
    ],
  });
});

test("does not invent a reason when the decisive report lines are missing", () => {
  assert.equal(parsePreservationReport("Not required", "job-unknown"), null);
});

test("recognizes protected dynamic HDR as a separate encoder decision", () => {
  const result = parsePreservationReport('{"adaptive_vmaf_status":"protected_dynamic_hdr"}', "job-hdr");
  assert.equal(result.preservationReason, "dynamic-hdr-protected");
  assert.match(result.preservationDetail, /geen oordeel dat de bron slecht is/i);
});

test("ignores status literals embedded in Flow source code", () => {
  assert.equal(parsePreservationReport("setUserVariable('adaptive_vmaf_status', 'protected_dynamic_hdr');", "job-code"), null);
});

test("signs historical webhook batches over HTTP or HTTPS and rejects other protocols", () => {
  const body = "[]";
  const timestamp = "1788080400";
  const nonce = "0123456789abcdef0123456789abcdef";
  const headers = createWebhookHeaders(
    "https://dashboard.test/api/webhooks/tdarr-quality/history?mode=exact",
    "secret",
    body,
    { timestamp, nonce },
  );
  const canonical = `${timestamp}\n${nonce}\nPOST\n/api/webhooks/tdarr-quality/history?mode=exact\n`;
  const signature = `sha256=${createHmac("sha256", "secret").update(canonical).update(body).digest("hex")}`;

  assert.equal(headers["x-media-codec-webhook-signature"], signature);
  assert.throws(() => createWebhookHeaders("ftp://dashboard.test/hook", "secret", body), /protocol/i);
});
