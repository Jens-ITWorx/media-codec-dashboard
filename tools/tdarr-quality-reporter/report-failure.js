const REPORTER_VERSION = "media-fidelity-reporter-2026.11";

function createFailureRunId(sourcePath, sourceStat, failureCode) {
  const { createHash } = require("crypto");
  const sourceGeneration = sourceStat ? `${sourceStat.mtimeMs}\n${sourceStat.size}` : "unknown-source-generation";
  return `tdarr-failure:${createHash("sha256").update(`${sourcePath}\n${sourceGeneration}\n${failureCode}`).digest("hex")}`;
}

function webhookRequestError(message, retryable = true) {
  const error = new Error(message);
  error.webhookRetryable = retryable;
  return error;
}

function sendWebhookAttempt(endpoint, secret, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const { transport, options } = createWebhookRequest(endpoint, secret, body, timeoutMs);
    const request = transport.request(options, (response) => {
      // The status line is the whole answer. Waiting for the body could hang on a connection that is cut off halfway.
      response.on("error", () => {});
      response.resume();
      const status = Number(response.statusCode || 0);
      if (status >= 200 && status < 300) {
        resolve();
        return;
      }
      const retryable = status === 408 || status === 425 || status === 429 || status >= 500 || status === 0;
      reject(webhookRequestError(`Media Fidelity webhook returned HTTP ${status || "unknown"}`, retryable));
    });
    request.on("timeout", () => request.destroy(webhookRequestError("Media Fidelity webhook timed out")));
    request.on("error", reject);
    request.end(body);
  });
}

async function postJsonWithRetry(endpoint, secret, body, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15_000;
  // Close to three minutes in total: a release restarts the dashboard, and a lost report costs a finished encode.
  const maxAttempts = options.maxAttempts ?? 8;
  const delaysMs = options.delaysMs ?? [750, 2_000, 5_000, 15_000, 30_000, 60_000, 60_000];
  const sleep = options.sleep ?? ((delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)));
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await sendWebhookAttempt(endpoint, secret, body, timeoutMs);
      return;
    } catch (error) {
      lastError = error;
      if (error?.webhookRetryable === false || attempt === maxAttempts) throw error;
      await sleep(delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] ?? 0);
    }
  }
  throw lastError;
}

function createWebhookRequest(endpoint, secret, body, timeoutMs, overrides = {}) {
  const { createHmac, randomBytes } = require("crypto");
  if (endpoint.username || endpoint.password) throw new Error("Media Fidelity webhook URL must not contain credentials");
  const transport = endpoint.protocol === "http:"
    ? require("http")
    : endpoint.protocol === "https:"
      ? require("https")
      : null;
  if (!transport) throw new Error(`Unsupported Media Fidelity webhook protocol: ${endpoint.protocol}`);
  const timestamp = String(overrides.timestamp ?? Math.floor(Date.now() / 1000));
  const nonce = overrides.nonce ?? randomBytes(16).toString("hex");
  const requestPath = `${endpoint.pathname}${endpoint.search}`;
  const canonical = `${timestamp}\n${nonce}\nPOST\n${requestPath}\n`;
  const signature = `sha256=${createHmac("sha256", secret).update(canonical).update(body).digest("hex")}`;
  return {
    transport,
    options: {
      hostname: endpoint.hostname, port: endpoint.port || undefined, path: requestPath, method: "POST", timeout: timeoutMs,
      headers: {
        "content-type": "application/json", "content-length": Buffer.byteLength(body),
        "x-media-codec-webhook-timestamp": timestamp,
        "x-media-codec-webhook-nonce": nonce,
        "x-media-codec-webhook-signature": signature,
      },
    },
  };
}

const reportFailure = async (args) => {
  const fs = require("fs");
  const WEBHOOK_URL_FILE = "/app/configs/vmaf-tools/media-fidelity-webhook-url";
  const WEBHOOK_SECRET_FILE = "/app/configs/vmaf-tools/media-fidelity-webhook-secret";
  const finish = (outputNumber) => ({ outputFileObj: args.inputFileObj, outputNumber, variables: args.variables });
  const user = (args.variables && args.variables.user) || {};
  const sourcePath = (args.originalLibraryFile && args.originalLibraryFile._id)
    || (args.inputFileObj && args.inputFileObj._id);

  const postJson = async (payload) => {
    const secret = fs.readFileSync(WEBHOOK_SECRET_FILE, "utf8").trim();
    const endpoint = new URL(fs.readFileSync(WEBHOOK_URL_FILE, "utf8").trim());
    const body = JSON.stringify(payload);
    await postJsonWithRetry(endpoint, secret, body, { timeoutMs: 15_000 });
  };

  try {
    if (!sourcePath) throw new Error("Source path is unavailable");
    if (String(user.media_fidelity_failure_recorded || "").toLowerCase() === "true") {
      args.jobLog(`Media Fidelity failure was already recorded: ${user.media_fidelity_failure_code || "quality-gate-failed"}`);
      return finish(1);
    }
    // No GPU says nothing about this file: recording it would use up the file's quality retry.
    const gpuUnavailable = /cannot load libcuda|could not dynamically load cuda|no device available for decoder|hardware device setup failed/i;
    if (String(user.media_fidelity_skip_webhook || "").toLowerCase() === "true"
      || gpuUnavailable.test(`${user.adaptive_vmaf_reason || ""}\n${user.media_fidelity_failure_detail || ""}`)) {
      args.jobLog(`Media Fidelity failure webhook overgeslagen wegens GPU/CUDA-infrastructuurfout (${user.media_fidelity_failure_code || "gpu-infra-unavailable"}).`);
      return finish(1);
    }
    const adaptiveStatus = String(user.adaptive_vmaf_status || "").toLowerCase();
    const validationStatus = String(user.adaptive_validation_status || "").toLowerCase();
    const adaptiveReason = String(user.adaptive_vmaf_reason || "").trim();
    const validationReason = String(user.adaptive_validation_reason || "").trim();
    const explicitCode = String(user.media_fidelity_failure_code || "").trim();
    const explicitStage = String(user.media_fidelity_failure_stage || "").trim();
    const explicitDetail = String(user.media_fidelity_failure_detail || "").trim();
    const explicitRetryable = String(user.media_fidelity_failure_retryable || "").trim().toLowerCase();
    let failureCode = explicitCode || "tdarr-flow-failed";
    let failureStage = explicitStage || "Tdarr-flow";
    let failureDetail = explicitDetail || adaptiveReason || validationReason || "De flow bereikte het foutpad zonder een specifieke plug-inmelding.";
    let failureRetryable = explicitRetryable ? explicitRetryable === "true" : true;
    if (!explicitCode && adaptiveStatus === "error") {
      failureCode = "quality-sample-failed";
      failureStage = "Adaptieve kwaliteitssteekproef";
      failureDetail = adaptiveReason || "De VMAF/XPSNR-steekproef kon niet worden afgerond.";
    } else if (!explicitCode && validationStatus && validationStatus !== "success") {
      failureCode = "hdr-or-stream-validation-failed";
      failureStage = "HDR- en streamvalidatie";
      failureDetail = validationReason || "De bron of output voldeed niet aan de HDR-/streamveiligheidscontrole.";
      failureRetryable = false;
    }
    let pending = null;
    try { pending = JSON.parse(user.media_fidelity_pending_result || "null"); } catch (_) { /* no pending quality result */ }
    if (!pending && failureCode === "tdarr-flow-failed") {
      // FFmpeg stopped. Whether the source itself can be read decides if another attempt makes sense.
      const probe = require("child_process").spawnSync("ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1", sourcePath], { encoding: "utf8", timeout: 15_000 });
      const probeError = String(probe.stderr || "").trim();
      if (!probe.error && (probe.status > 0 || /ebml|invalid data|moov atom|corrupt|invalid nal/i.test(probeError))) {
        failureCode = "source-corrupt";
        failureStage = "Bronbestand corrupt";
        failureDetail = probeError.split(/\r?\n/).slice(0, 3).join(" | ") || "Bronbestand kon niet foutloos worden uitgelezen door ffprobe.";
        failureRetryable = false;
      } else {
        failureCode = "ffmpeg-encode-failed";
        failureStage = "FFmpeg-transcode";
        failureDetail = "FFmpeg-transcode stopte met een fout (controleer EBML/bitstream of muxing in het Tdarr job report).";
      }
    }
    if (pending && !explicitCode) {
      // The output was approved, so only the replacement itself can have failed: usually a full disk, never the quality.
      failureCode = "replacement-failed";
      failureStage = "Vervangen van het origineel";
      failureDetail = "De omzetting was goedgekeurd, maar het origineel kon niet worden vervangen. Controleer of er genoeg vrije ruimte is.";
      failureRetryable = true;
    }
    const sourceStat = await fs.promises.stat(sourcePath).catch(() => null);
    const now = new Date().toISOString();
    const externalRunId = pending?.externalRunId || createFailureRunId(sourcePath, sourceStat, failureCode);
    await postJson({
      ...(user.media_fidelity_quality_retry ? { qualityRetry: JSON.parse(user.media_fidelity_quality_retry), cq: Number.isFinite(Number(user.qual)) ? Number(user.qual) : null } : {}),
      externalRunId, sourcePath, state: "failed", pipelineVersion: REPORTER_VERSION,
      sourceSizeBytes: pending?.sourceSizeBytes ?? (sourceStat ? sourceStat.size : null),
      completedAt: now, error: `${failureStage}: ${failureDetail}`,
      failureCode, failureStage, failureDetail, failureRetryable,
    });
    args.jobLog(`Media Fidelity failure recorded: ${failureCode}; ${failureDetail}`);
    return finish(1);
  } catch (error) {
    args.jobLog(`Media Fidelity failure reporter could not record diagnostics: ${error && error.stack ? error.stack : String(error)}`);
    return finish(4);
  }
};

reportFailure.createFailureRunId = createFailureRunId;
reportFailure.createWebhookRequest = createWebhookRequest;
reportFailure.postJsonWithRetry = postJsonWithRetry;
module.exports = reportFailure;
