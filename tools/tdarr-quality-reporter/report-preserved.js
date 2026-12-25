const REPORTER_VERSION = "media-fidelity-reporter-2026.11";

function parseQualityRetry(raw) {
  if (!raw) return null;
  const value = JSON.parse(String(raw));
  if (!value || !/^[a-f0-9]{64}$/.test(value.sourceFingerprint) || !Number.isInteger(value.attempt) || value.attempt < 1 || value.attempt > 6
    || (value.attempt === 1 ? value.parentRunId !== null : typeof value.parentRunId !== "string" || value.parentRunId.length === 0)) throw new Error("Invalid preservation retry identity");
  return { sourceFingerprint: value.sourceFingerprint, attempt: value.attempt, parentRunId: value.parentRunId };
}

function preservationRunId(sourcePath, sourceStat, reason, qualityRetry = null, encoderPass = "") {
  const { createHash } = require("crypto");
  const identity = `${sourcePath}\n${sourceStat.mtimeMs}\n${sourceStat.size}\n${reason}`;
  const retryIdentity = qualityRetry ? `\n${qualityRetry.sourceFingerprint}\n${qualityRetry.attempt}\n${qualityRetry.parentRunId ?? ""}` : "";
  // An encoder pass re-decides an already kept source; it must not reuse that run id.
  const passIdentity = encoderPass ? `\npass:${encoderPass}` : "";
  return `tdarr-preserved:${createHash("sha256").update(identity + retryIdentity + passIdentity).digest("hex")}`;
}

function createAdaptiveEvidence(evidence, metric) {
  const observations = Array.isArray(evidence && evidence.observations) ? evidence.observations : [];
  return evidence && typeof evidence === "object" && !Array.isArray(evidence)
    ? { provenance: "tdarr-flow", ...evidence, quality: observations.length > 0 ? "exact" : "partial" }
    : { provenance: "tdarr-flow", quality: "partial", metric: metric.toLowerCase() || null };
}

function createOutputSizeEvidence(sourceSizeBytes, outputSizeBytes) {
  return { provenance: "tdarr-flow", quality: outputSizeBytes === null ? "partial" : "exact",
    decision: "actual-output-size-limit", sourceSizeBytes, outputSizeBytes,
    outputSourcePercent: outputSizeBytes === null ? null : outputSizeBytes / sourceSizeBytes * 100 };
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
      hostname: endpoint.hostname,
      port: endpoint.port || undefined,
      path: requestPath,
      method: "POST",
      timeout: timeoutMs,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        "x-media-codec-webhook-timestamp": timestamp,
        "x-media-codec-webhook-nonce": nonce,
        "x-media-codec-webhook-signature": signature,
      },
    },
  };
}

function webhookRequestError(message, retryable = true) {
  const error = new Error(message);
  error.webhookRetryable = retryable;
  return error;
}

function getPolicyVersion(user = {}) {
  return String(user.adaptive_policy_version || "adaptive-av1-v1");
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

const reportPreserved = async (args) => {
  const fs = require("fs");

  const WEBHOOK_URL_FILE = "/app/configs/vmaf-tools/media-fidelity-webhook-url";
  const WEBHOOK_SECRET_FILE = "/app/configs/vmaf-tools/media-fidelity-webhook-secret";
  const REQUEST_TIMEOUT_MS = 15 * 1000;
  const finish = (outputNumber) => ({ outputFileObj: args.inputFileObj, outputNumber, variables: args.variables });
  const user = (args.variables && args.variables.user) || {};

  const postJson = async (payload) => {
    const secret = fs.readFileSync(WEBHOOK_SECRET_FILE, "utf8").trim();
    const webhookUrl = fs.readFileSync(WEBHOOK_URL_FILE, "utf8").trim();
    if (!secret || !webhookUrl) throw new Error("Media Fidelity webhook configuration is incomplete");
    const body = JSON.stringify(payload);
    const endpoint = new URL(webhookUrl);
    await postJsonWithRetry(endpoint, secret, body, { timeoutMs: REQUEST_TIMEOUT_MS });
  };

  try {
    const sourcePath = (args.originalLibraryFile && args.originalLibraryFile._id)
      || (args.inputFileObj && args.inputFileObj._id);
    if (!sourcePath) throw new Error("Source path is unavailable");
    const sourceStat = await fs.promises.stat(sourcePath);
    const outputPath = args.inputFileObj && args.inputFileObj._id;
    const outputStat = outputPath && outputPath !== sourcePath ? await fs.promises.stat(outputPath) : null;
    const adaptiveStatus = String(user.adaptive_vmaf_status || "").toLowerCase();
    const explicitReason = String(user.media_fidelity_preservation_reason || "").toLowerCase();
    const metric = String(user.adaptive_quality_metric || "").toUpperCase();
    const rawReason = String(user.adaptive_vmaf_reason || "").trim();
    let adaptiveEvidence = null;
    try { adaptiveEvidence = JSON.parse(String(user.adaptive_quality_evidence || "null")); } catch (_) { adaptiveEvidence = null; }

    let preservationReason = "legacy-unspecified";
    let preservationDetail = "De adaptieve Tdarr-flow behield het origineel; de specifieke oudere redencode was niet beschikbaar";
    let preservationEvidence = { provenance: "tdarr-flow", quality: "partial" };
    if (explicitReason === "actual-output-size-limit") {
      preservationReason = "quality-size-tradeoff";
      const outputPercent = outputStat && sourceStat.size > 0 ? (outputStat.size / sourceStat.size) * 100 : null;
      preservationDetail = outputPercent === null
        ? "De volledige AV1-uitvoer viel buiten de ingestelde veilige bestandsgrootteband. Het origineel bleef behouden; de tijdelijke encode werd niet als een AV1-validatiefout behandeld"
        : `De volledige AV1-uitvoer was ${outputPercent.toFixed(1)}% van het bronbestand en viel buiten de ingestelde veilige bestandsgrootteband. Het origineel bleef behouden; de tijdelijke encode werd niet als een AV1-validatiefout behandeld`;
      preservationEvidence = createOutputSizeEvidence(sourceStat.size, outputStat?.size ?? null);
    } else if (adaptiveStatus === "unsuitable") {
      preservationReason = "quality-size-tradeoff";
      const observations = Array.isArray(adaptiveEvidence && adaptiveEvidence.observations) ? adaptiveEvidence.observations : [];
      preservationEvidence = createAdaptiveEvidence(adaptiveEvidence, metric);
      if (observations.length > 0) {
        const best = observations.reduce((current, item) => Number(item.score) > Number(current.score) ? item : current);
        const compact = observations.reduce((current, item) => Number(item.predictedSourcePercent) < Number(current.predictedSourcePercent) ? item : current);
        const describe = (item) => `CQ ${item.cq}: ${metric} ${item.score}, ${item.predictedSourcePercent}% van de bronvideo`;
        const pass = adaptiveEvidence && adaptiveEvidence.encoderPass;
        preservationDetail = pass === "gpu-measure"
          ? `GPU-meting zonder groottegrens: ${metric} ≥ ${preservationEvidence.threshold} vraagt meer dan de bronvideo. ${describe(best)}${best.cq === compact.cq ? "" : `; meest compact getest: ${describe(compact)}`}. Het origineel blijft; het dashboard beslist of een SVT-AV1-poging (CPU) zinvol is`
          : `${pass === "svt-av1" ? "SVT-AV1 (CPU): " : ""}${metric} ≥ ${preservationEvidence.threshold} en maximaal ${preservationEvidence.maximumSourcePercent}% waren vereist. ${describe(best)}${best.cq === compact.cq ? "" : `; meest compact getest: ${describe(compact)}`}. Geen kandidaat haalde beide grenzen. Dit is geen bewijs dat de bron slecht is; alleen de afzonderlijke bronanalyse bepaalt of vervangen zinvol is`;
      } else {
        preservationDetail = `Geen AV1-instelling voldeed tegelijk aan ${metric || "de kwaliteitsdrempel"} en de ingestelde ruimtebesparingsgrens${rawReason ? ` (${rawReason})` : ""}. Dit is geen bewijs dat de bron slecht is; alleen de afzonderlijke bronanalyse bepaalt of vervangen zinvol is`;
      }
    } else if (adaptiveStatus === "protected_dynamic_hdr") {
      preservationReason = "dynamic-hdr-protected";
      preservationDetail = "De dynamische HDR-bron had geen verifieerbare PQ/BT.2020 HDR10-basislaag. Automatische conversie bleef daarom geblokkeerd; dit is een metadata-beschermingsbesluit, geen oordeel dat de bron slecht is";
      preservationEvidence = { provenance: "tdarr-flow", quality: "exact" };
    } else if (adaptiveStatus === "ambiguous_hdr") {
      preservationReason = "ambiguous-hdr-metadata";
      preservationDetail = "BT.2020-kleurmetadata had geen eenduidige PQ- of HLG-transferfunctie. Vervangen is pas nodig als de afzonderlijke bronanalyse dat bevestigt";
      preservationEvidence = { provenance: "tdarr-flow", quality: "exact" };
    }

    const error = `Bewust behouden: ${preservationDetail}. Het originele bestand is niet vervangen.`;
    const qualityRetry = parseQualityRetry(user.media_fidelity_quality_retry);
    const encoderPass = ["gpu-measure", "svt-av1"].includes(String(user.media_fidelity_encoder_pass || "")) ? String(user.media_fidelity_encoder_pass) : "";
    const runId = preservationRunId(sourcePath, sourceStat, preservationReason, qualityRetry, encoderPass);
    await postJson({
      ...(qualityRetry ? { qualityRetry, ...(Number.isFinite(Number(user.qual)) && String(user.qual ?? "").trim() !== "" ? { cq: Number(user.qual) } : {}) } : {}),
      externalRunId: runId,
      sourcePath,
      state: "failed",
      pipelineVersion: REPORTER_VERSION,
      policyVersion: getPolicyVersion(user),
      sourceSizeBytes: sourceStat.size,
      completedAt: new Date().toISOString(),
      error,
      preservationReason,
      preservationDetail,
      preservationEvidence,
    });
    args.jobLog(`Media Fidelity preserve decision recorded: ${preservationReason}; ${preservationDetail}`);
    return finish(1);
  } catch (error) {
    const message = error && error.stack ? error.stack : String(error);
    user.media_fidelity_failure_recorded = "false";
    user.media_fidelity_failure_code = "preservation-reporting-failed";
    user.media_fidelity_failure_stage = "Behoudsrapportage";
    user.media_fidelity_failure_detail = message.slice(-2000);
    user.media_fidelity_failure_retryable = "true";
    args.jobLog(`Media Fidelity preserve reporting failed; flow stops safely: ${message}`);
    return finish(4);
  }
};

reportPreserved.createWebhookRequest = createWebhookRequest;
reportPreserved.postJsonWithRetry = postJsonWithRetry;
reportPreserved.getPolicyVersion = getPolicyVersion;
reportPreserved.parseQualityRetry = parseQualityRetry;
reportPreserved.preservationRunId = preservationRunId;
reportPreserved.createAdaptiveEvidence = createAdaptiveEvidence;
reportPreserved.createOutputSizeEvidence = createOutputSizeEvidence;
module.exports = reportPreserved;
