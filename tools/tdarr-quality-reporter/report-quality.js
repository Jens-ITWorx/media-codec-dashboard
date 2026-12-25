const REPORTER_VERSION = "media-fidelity-reporter-2026.11";
// media-fidelity-quality-preservation-2026.26

function rejectionOutput(verdict, validationPassed) {
  return verdict.failureCode === "quality-threshold-failed" && validationPassed ? 2 : 4;
}
const FINAL_VERIFICATION_VERSION = "media-fidelity-final-output-2026.16+frame-alignment-2026.30+video-end-2026.41";
const FRAME_ALIGNMENT_VERSION = "media-fidelity-frame-alignment-2026.30";

function comparisonTiming(sourceVideo, outputVideo) {
  const rate = value => {
    const parts = String(value || "").split("/").map(Number);
    return parts.length === 2 && parts.every(Number.isFinite) && parts[0] > 0 && parts[1] > 0 ? parts[0] / parts[1] : NaN;
  };
  // The stream base rate must match exactly. A container average (MP4 derives it
  // from frame count and duration) may drift by a fraction of one frame over the
  // whole file; at most 0.1% is accepted. Every sample must still decode exactly
  // contiguous frame ticks on both sides, so duplicated or missing frames fail.
  const fps = rate(sourceVideo.r_frame_rate);
  const averages = [rate(sourceVideo.avg_frame_rate), rate(outputVideo.avg_frame_rate)];
  if (!Number.isFinite(fps) || fps < 1 || fps > 240
    || !Number.isFinite(rate(outputVideo.r_frame_rate)) || Math.abs(rate(outputVideo.r_frame_rate) - fps) > 0.00001
    || averages.some(value => !Number.isFinite(value) || Math.abs(value / fps - 1) > 0.001)) {
    throw new Error("Frame alignment requires matching constant frame rates; source preserved");
  }
  const sourceStart = Number(sourceVideo.start_time);
  const outputStart = Number(outputVideo.start_time);
  if (sourceVideo.start_time == null || outputVideo.start_time == null || ![sourceStart, outputStart].every(Number.isFinite)) throw new Error("Missing video timestamp origin; source preserved");
  const interlaced = ["tt", "bb", "tb", "bt"].includes(String(sourceVideo.field_order || "").toLowerCase());
  return { fps, timebase: sourceVideo.r_frame_rate.split("/").reverse().join("/"), sourceStart, outputStart, ...(interlaced ? { interlaced } : {}) };
}

function validateComparisonFrames(frames, frameCount, interlaced = false) {
  // Interlaced video can be reported at field rate (1080i25 as 50/1): both sides then decode to exactly half the frames.
  const half = frameCount / 2;
  const expected = interlaced && frameCount % 2 === 0 && frames.dist.length === half && frames.ref.length === half ? half : frameCount;
  for (const name of ["dist", "ref"]) {
    if (frames[name].length !== expected || frames[name].some((pts, index) => pts !== index)) {
      throw new Error(`Unreliable ${name} frame alignment (${frames[name].length}/${expected}); source preserved`);
    }
  }
}

function describeSampleCalibration(metric, user, finalScore) {
  const raw = user[metric === "xpsnr" ? "adaptive_xpsnr" : "adaptive_vmaf"];
  const sampleScore = raw == null || raw === "" ? NaN : Number(raw);
  if (!Number.isFinite(sampleScore)) return "";
  return `proefmeting=${sampleScore.toFixed(3)}; eindmeting=${finalScore.toFixed(3)}; verschil=${(finalScore - sampleScore).toFixed(3)}; verschillende steekproeven, geen garantie voor de eindmeting`;
}

function sourceFingerprint(sourcePath, sourceStat) {
  if (!sourcePath || !sourceStat || !Number.isFinite(sourceStat.size) || !Number.isFinite(sourceStat.mtimeMs)) {
    throw new Error("Source generation identity is incomplete");
  }
  const { createHash } = require("crypto");
  return createHash("sha256").update(`${sourcePath}\n${sourceStat.size}\n${sourceStat.mtimeMs}\n${sourceStat.ino}`).digest("hex");
}

function comparisonArguments(source, output, metric, start, duration, sourceStream = "v:0", outputStream = "v:0", pixelFormat = "yuv420p", timing, distShift = 0) {
  if (!["vmaf", "xpsnr"].includes(metric)) throw new Error("Unsupported comparison metric");
  if (!Number.isInteger(distShift) || Math.abs(distShift) > 1) throw new Error("Unsupported comparison frame shift");
  if (!["yuv420p", "yuv420p10le"].includes(pixelFormat)) throw new Error("Unsupported comparison pixel format");
  const format = metric === "xpsnr" ? "yuv420p10le" : pixelFormat;
  if (!timing || !Number.isFinite(timing.fps)) throw new Error("Missing comparison timing");
  const first = Math.max(0, Math.ceil(start * timing.fps));
  const count = Math.max(1, Math.floor(duration * timing.fps));
  // Decode a short preroll, preserve absolute timestamps, then select the same
  // frame interval on both timelines. Integer frame ticks remove Matroska's
  // millisecond rounding jitter without manufacturing or dropping frames. The
  // quarter-tick bias tolerates sub-tick mux jitter, including source frames
  // delayed by half a tick, without rounding alternating frames into duplicates.
  // Contiguous decoded ticks are independently checked before accepting a score.
  const seek = origin => Math.max(origin, origin + (first - Math.ceil(2 * timing.fps)) / timing.fps);
  // distShift selects the output window one frame earlier or later. A source with a
  // single timestamp jump (a dropped or late frame) can leave the output one tick
  // off after that point; the caller only tries a shift when a sample is below target.
  const chain = (stream, origin, name, from) => `[${stream}]format=${format},settb=AVTB,setpts=floor((PTS*TB-(${origin}))*${timing.fps}+0.25)/(${timing.fps}*TB),settb=expr=${timing.timebase},trim=start_pts=${from}:end_pts=${from + count},setpts=PTS-${from},showinfo@${name}=checksum=0[${name}]`;
  const filter = metric === "xpsnr" ? "[ref][dist]xpsnr=shortest=1:repeatlast=0" : "[dist][ref]libvmaf=model=version=vmaf_v0.6.1:n_threads=2:shortest=1:repeatlast=0";
  return ["-hide_banner", "-nostdin", "-copyts", "-threads", "2", "-seek_timestamp", "1", "-ss", String(seek(timing.outputStart)), "-t", String(duration + 25), "-i", output,
    "-threads", "2", "-seek_timestamp", "1", "-ss", String(seek(timing.sourceStart)), "-t", String(duration + 25), "-i", source,
    "-filter_complex_threads", "2", "-filter_complex",
    `${chain(`0:${outputStream}`, timing.outputStart, "dist", first + distShift)};${chain(`1:${sourceStream}`, timing.sourceStart, "ref", first)};${filter}`,
    "-an", "-sn", "-f", "null", "-"];
}

function parseFinalScore(metric, stderr) {
  const matches = metric === "vmaf" ? [...stderr.matchAll(/VMAF score:\s*([\d.]+)/g)]
    : [...stderr.matchAll(/XPSNR[^\r\n]*?\by:\s*([\d.]+|inf)[^\r\n]*?\bu:\s*([\d.]+|inf)[^\r\n]*?\bv:\s*([\d.]+|inf)/gi)];
  const match = matches.at(-1);
  if (!match) throw new Error(`Missing final ${metric} comparison result`);
  const scores = match.slice(1).map(value => value.toLowerCase() === "inf" ? 100 : Number(value));
  if (scores.some(value => !Number.isFinite(value))) throw new Error("Non-finite final quality score");
  return Math.min(...scores);
}

// A sample below target is measured again with the output one frame earlier and
// later; the best contiguous result counts. A correctly aligned encode only scores
// lower when shifted, and a genuinely poor encode stays poor at every offset.
async function bestAlignedSample(runSample, retryBelow) {
  let best = { score: await runSample(0), shift: 0 };
  if (!Number.isFinite(retryBelow) || best.score >= retryBelow) return best;
  for (const shift of [-1, 1]) {
    try {
      const score = await runSample(shift);
      if (score > best.score) best = { score, shift };
    } catch (_) { /* a shifted window that fails its own frame check does not count */ }
  }
  return best;
}

// Identical frames have an infinite XPSNR, stored as 100. A black sample says nothing about the encode, so it must not
// lift the mean of the samples that do show a difference. VMAF has no such value: 100 is an ordinary score there.
function meanMeasuredScore(metric, scores) {
  const measured = metric === "xpsnr" ? scores.filter(score => score < 100) : scores;
  const counted = measured.length > 0 ? measured : scores;
  return counted.reduce((sum, score) => sum + score, 0) / counted.length;
}

function highestTimestamp(csv) {
  let highest = null;
  for (const line of csv.split(/\r?\n/)) {
    // "pts,dts": some containers (AVI) carry no pts.
    const value = line.split(",").map(part => part.trim() === "" ? NaN : Number(part)).find(Number.isFinite);
    if (value !== undefined && (highest === null || value > highest)) highest = value;
  }
  return highest;
}

function readLastVideoTimestamp(binary, input, streamIndex, from) {
  const { spawn } = require("child_process");
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ["-v", "error", "-select_streams", String(streamIndex), "-read_intervals", `${from}%`,
      "-show_entries", "packet=pts_time,dts_time", "-of", "csv=p=0", input], { stdio: ["ignore", "pipe", "pipe"] });
    let highest = null;
    let pending = "";
    let stderr = "";
    let timedOut = false;
    const take = text => { const value = highestTimestamp(text); if (value !== null && (highest === null || value > highest)) highest = value; };
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 10 * 60 * 1000);
    child.stdout.on("data", chunk => {
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop();
      take(lines.join("\n"));
    });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", code => {
      clearTimeout(timer);
      if (code !== 0 || timedOut) return reject(new Error(`Video end check failed (${code}, timeout=${timedOut}): ${stderr}`));
      take(pending);
      resolve(highest !== null && highest >= from ? highest : null);
    });
  });
}

// The samples end at about 90% of the running time, and audio alone keeps the container's duration intact. Neither
// notices a picture that stops early, so the last video timestamps of both files are compared as well.
const MAX_VIDEO_END_GAP_SECONDS = 2;

async function compareVideoEnds({ source, output, duration, readLast }) {
  // Near the end first; a source whose own picture ends well before its audio needs a wider look.
  for (const margin of [30, 600, Infinity]) {
    const from = Math.max(0, duration - margin);
    const sourceLast = await readLast(source.path, from, source.index);
    if (sourceLast === null) continue;
    const outputLast = await readLast(output.path, from, output.index);
    const relative = (last, start) => last === null ? null : Number((last - start).toFixed(3));
    const ends = { sourceEnd: relative(sourceLast, source.start), outputEnd: relative(outputLast, output.start) };
    return { passed: ends.outputEnd !== null && ends.sourceEnd - ends.outputEnd <= MAX_VIDEO_END_GAP_SECONDS, ...ends };
  }
  throw new Error("Video end of the source could not be determined; source preserved");
}

async function compareFinalOutput(binary, source, output, metric, duration, sourceStream, outputStream, pixelFormat, timing, retryBelow = NaN) {
  const { spawn } = require("child_process");
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Invalid comparison duration");
  const sampleDuration = Math.min(8, duration);
  const scores = [];
  const offsets = [];
  for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const start = Math.max(0, (duration - sampleDuration) * fraction);
    const runSample = (distShift) => new Promise((resolve, reject) => {
      const child = spawn(binary, comparisonArguments(source, output, metric, start, sampleDuration, sourceStream, outputStream, pixelFormat, timing, distShift), { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      let pending = "";
      const frames = { dist: [], ref: [] };
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 10 * 60 * 1000);
      child.stderr.on("data", chunk => {
        stderr = (stderr + chunk).slice(-32000);
        pending += chunk.toString();
        const lines = pending.split(/\r?\n/);
        pending = lines.pop().slice(-4000);
        for (const line of lines) {
          const match = line.match(/showinfo@(dist|ref).*?\bn:\s*\d+\s+pts:\s*(-?\d+)/);
          if (match && frames[match[1]].length < 2000) frames[match[1]].push(Number(match[2]));
        }
      });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        if (code !== 0 || timedOut) return reject(new Error(`Final comparison failed (${code}, timeout=${timedOut}): ${stderr.slice(-2000)}`));
        try {
          validateComparisonFrames(frames, Math.max(1, Math.floor(sampleDuration * timing.fps)), timing.interlaced);
          resolve(parseFinalScore(metric, stderr));
        } catch (error) { reject(error); }
      });
    });
    const best = await bestAlignedSample(runSample, retryBelow);
    scores.push(best.score);
    offsets.push(best.shift);
  }
  return { score: meanMeasuredScore(metric, scores), scores, offsets, sampleCount: scores.length, sampleDurationSeconds: sampleDuration };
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

function qualityThreshold(metric) {
  if (metric === "xpsnr") return 41;
  if (metric === "vmaf") return 95;
  throw new Error("Unsupported quality metric");
}

function createQualityVerdict(metric, meanScore, threshold, validationPassed, details) {
  const comparisonPassed = meanScore >= threshold;
  const resultPassed = comparisonPassed && validationPassed;
  return {
    comparisonPassed,
    resultPassed,
    state: resultPassed ? "completed" : "failed",
    error: resultPassed
      ? null
      : comparisonPassed
        ? `Post-encode validation failed: ${details}`
        : `${metric.toUpperCase()} ${meanScore.toFixed(3)} is below ${threshold}`,
    failureCode: resultPassed ? null : comparisonPassed ? "post-encode-validation-failed" : "quality-threshold-failed",
    failureStage: resultPassed ? null : comparisonPassed ? "Post-encode streamvalidatie" : "Post-encode kwaliteitsvergelijking",
    failureDetail: resultPassed ? null : comparisonPassed ? details : `${metric.toUpperCase()} ${meanScore.toFixed(3)} < ${threshold}`,
    failureRetryable: resultPassed ? null : false,
  };
}

function describeHdrPolicy(user) {
  if (String(user.adaptive_hdr_fallback || "").toLowerCase() !== "dynamic-to-hdr10") return null;
  const source = String(user.adaptive_source_hdr_type || "dynamic_hdr").toLowerCase();
  const sourceLabel = source === "dolby_vision" ? "Dolby Vision" : source === "hdr10_plus" ? "HDR10+" : "Dynamische HDR";
  return `${sourceLabel}->HDR10`;
}

const reportQuality = async (args) => {
  const { createHash } = require("crypto");
  const fs = require("fs");
  const path = require("path");

  const FFMPEG_BIN = "/app/configs/vmaf-tools/ffmpeg-n8.1-latest-linux64-gpl-8.1/bin";
  const FFPROBE = path.join(FFMPEG_BIN, "ffprobe");
  const WEBHOOK_URL_FILE = "/app/configs/vmaf-tools/media-fidelity-webhook-url";
  const WEBHOOK_SECRET_FILE = "/app/configs/vmaf-tools/media-fidelity-webhook-secret";
  const PROBE_TIMEOUT_MS = 2 * 60 * 1000;
  const REQUEST_TIMEOUT_MS = 15 * 1000;
  const finish = (outputNumber) => ({ outputFileObj: args.inputFileObj, outputNumber, variables: args.variables });
  const user = (args.variables && args.variables.user) || {};

  const runProbe = (input) => new Promise((resolve, reject) => {
    const { spawn } = require("child_process");
    const child = spawn(FFPROBE, [
      "-v", "error", "-show_streams", "-show_format", "-of", "json", input,
    ], {
      env: { ...process.env, PATH: `${FFMPEG_BIN}:${process.env.PATH || ""}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, PROBE_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-8000); });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`ffprobe stopped with code ${code}${signal ? ` (${signal})` : ""}: ${stderr}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(new Error(`ffprobe returned invalid JSON: ${error.message}`));
      }
    });
  });

  const streamSignature = (stream) => [
    String(stream.codec_name || "unknown").toLowerCase(),
    Number(stream.channels || 0),
    String(stream.sample_rate || ""),
    String((stream.tags && stream.tags.language) || "und").toLowerCase(),
  ].join(":");
  const subtitleSignature = (stream) => [
    String(stream.codec_name || "unknown").toLowerCase(),
    String((stream.tags && stream.tags.language) || "und").toLowerCase(),
    Number((stream.disposition && stream.disposition.forced) || 0),
  ].join(":");
  const sameMultiset = (left, right) => (
    left.length === right.length
    && [...left].sort().every((value, index) => value === [...right].sort()[index])
  );
  const is10Bit = (stream) => {
    const bits = Number(stream.bits_per_raw_sample || stream.bits_per_sample || 0);
    const pixFmt = String(stream.pix_fmt || "").toLowerCase();
    const profile = String(stream.profile || "").toLowerCase();
    return bits > 8 || pixFmt.includes("10") || pixFmt.includes("p010") || profile.includes("10");
  };

  const postJson = async (payload) => {
    const secret = fs.readFileSync(WEBHOOK_SECRET_FILE, "utf8").trim();
    if (!secret) throw new Error("Media Fidelity webhook secret is empty");
    const webhookUrl = fs.readFileSync(WEBHOOK_URL_FILE, "utf8").trim();
    if (!webhookUrl) throw new Error("Media Fidelity webhook URL is empty");
    const body = JSON.stringify(payload);
    const endpoint = new URL(webhookUrl);
    await postJsonWithRetry(endpoint, secret, body, { timeoutMs: REQUEST_TIMEOUT_MS });
  };

  try {
    const sourcePath = args.originalLibraryFile && args.originalLibraryFile._id;
    const outputPath = args.inputFileObj && args.inputFileObj._id;
    if (!sourcePath || !outputPath) throw new Error("Source or output path is unavailable");

    const [sourceProbe, outputProbe, sourceStat, outputStat] = await Promise.all([
      runProbe(sourcePath),
      runProbe(outputPath),
      fs.promises.stat(sourcePath),
      fs.promises.stat(outputPath),
    ]);
    const sourceStreams = sourceProbe.streams || [];
    if (user.media_fidelity_quality_retry) {
      const expected = JSON.parse(user.media_fidelity_quality_retry).sourceFingerprint;
      const actual = sourceFingerprint(sourcePath, sourceStat);
      if (expected !== actual) throw new Error("Source generation changed during encoding; replacement is blocked");
    }
    const outputStreams = outputProbe.streams || [];
    const sourceVideo = sourceStreams.find((stream) => stream.codec_type === "video" && Number(stream.disposition && stream.disposition.attached_pic) !== 1);
    const outputVideo = outputStreams.find((stream) => stream.codec_type === "video" && Number(stream.disposition && stream.disposition.attached_pic) !== 1);
    if (!sourceVideo || !outputVideo) throw new Error("A primary source or output video stream is missing");

    const sourceAudio = sourceStreams.filter((stream) => stream.codec_type === "audio").map(streamSignature);
    const outputAudio = outputStreams.filter((stream) => stream.codec_type === "audio").map(streamSignature);
    // The flow drops subtitle streams without a known codec: Matroska cannot hold them.
    const sourceSubtitles = sourceStreams.filter((stream) => stream.codec_type === "subtitle"
      && !["", "none", "unknown"].includes(String(stream.codec_name || "").trim().toLowerCase())).map(subtitleSignature);
    const outputSubtitles = outputStreams.filter((stream) => stream.codec_type === "subtitle").map(subtitleSignature);
    const audioPassed = sameMultiset(sourceAudio, outputAudio);
    const subtitlesPassed = sameMultiset(sourceSubtitles, outputSubtitles);

    const outputFormats = String((outputProbe.format && outputProbe.format.format_name) || "").toLowerCase();
    const sourceDuration = Number(sourceProbe.format && sourceProbe.format.duration);
    const outputDuration = Number(outputProbe.format && outputProbe.format.duration);
    const durationRatio = sourceDuration > 0 && outputDuration > 0 ? outputDuration / sourceDuration : 0;
    const containerPassed = outputFormats.split(",").includes("matroska") && durationRatio >= 0.995 && durationRatio <= 1.005;

    const sourceTransfer = String(sourceVideo.color_transfer || "").toLowerCase();
    const sourceIsHdr = sourceTransfer === "smpte2084" || sourceTransfer === "arib-std-b67";
    const hdrMetadataPassed = !sourceIsHdr || (
      is10Bit(outputVideo)
      && String(outputVideo.color_transfer || "").toLowerCase() === sourceTransfer
      && String(outputVideo.color_primaries || "").toLowerCase() === String(sourceVideo.color_primaries || "").toLowerCase()
      && String(outputVideo.color_space || "").toLowerCase() === String(sourceVideo.color_space || "").toLowerCase()
      && String(user.adaptive_validation_status || "").toLowerCase() === "success"
    );
    const av1Passed = String(outputVideo.codec_name || "").toLowerCase() === "av1";

    const metric = String(user.adaptive_quality_metric || "").toLowerCase();
    if (metric !== "vmaf" && metric !== "xpsnr") throw new Error(`Unsupported quality metric: ${metric || "missing"}`);
    const pixelFormat = user.adaptive_pix_fmt === "yuv420p10le" ? "yuv420p10le" : "yuv420p";
    const timing = comparisonTiming(sourceVideo, outputVideo);
    const finalComparison = await compareFinalOutput(path.join(FFMPEG_BIN, "ffmpeg"), sourcePath, outputPath, metric, Math.min(sourceDuration, outputDuration), sourceVideo.index, outputVideo.index, pixelFormat, timing, qualityThreshold(metric));
    args.jobLog(`${FRAME_ALIGNMENT_VERSION}: ${metric} samples=${JSON.stringify(finalComparison.scores)}; offsets=${JSON.stringify(finalComparison.offsets)}; fps=${timing.fps}; contiguous frames verified`);
    const meanScore = finalComparison.score;
    if (!Number.isFinite(meanScore)) throw new Error(`${metric.toUpperCase()} score is missing`);
    const threshold = qualityThreshold(metric);
    const videoEnds = await compareVideoEnds({
      source: { path: sourcePath, index: sourceVideo.index, start: timing.sourceStart },
      output: { path: outputPath, index: outputVideo.index, start: timing.outputStart },
      duration: Math.min(sourceDuration, outputDuration),
      readLast: (input, from, index) => readLastVideoTimestamp(FFPROBE, input, index, from),
    });
    const sampleCount = finalComparison.sampleCount;
    const sampleDurationSeconds = finalComparison.sampleDurationSeconds;
    const validationPassed = av1Passed && hdrMetadataPassed && audioPassed && subtitlesPassed && containerPassed && videoEnds.passed;
    const outputGenerationKey = createHash("sha256").update(`${sourcePath}\n${outputPath}\n${outputStat.mtimeMs}\n${outputStat.size}`).digest("hex");
    const runId = `tdarr-flow:${outputGenerationKey}`;
    const hdrPolicy = describeHdrPolicy(user);
    const details = [
      `AV1=${av1Passed}`,
      `HDR=${hdrMetadataPassed}`,
      ...(hdrPolicy ? [`HDRpolicy=${hdrPolicy}`] : []),
      `audio=${audioPassed} (${sourceAudio.length}/${outputAudio.length})`,
      `subtitles=${subtitlesPassed} (${sourceSubtitles.length}/${outputSubtitles.length})`,
      `container=${containerPassed}`,
      `durationRatio=${durationRatio.toFixed(6)}`,
      `videoEnd=${videoEnds.passed} (${videoEnds.sourceEnd}/${videoEnds.outputEnd} s)`,
    ].join("; ");
    const verdict = createQualityVerdict(metric, meanScore, threshold, validationPassed, details);
    const calibration = describeSampleCalibration(metric, user, meanScore);
    if (calibration) {
      args.jobLog(`Media Fidelity sample calibration: ${calibration}`);
      if (!verdict.comparisonPassed) verdict.failureDetail += `; ${calibration}`;
    }

    const payload = {
      ...(user.media_fidelity_quality_retry ? { qualityRetry: JSON.parse(user.media_fidelity_quality_retry) } : {}),
      externalRunId: runId,
      sourcePath,
      outputPath,
      sourceCodec: String(sourceVideo.codec_name || "unknown").toLowerCase(),
      outputCodec: String(outputVideo.codec_name || "unknown").toLowerCase(),
      pipelineVersion: REPORTER_VERSION,
      policyVersion: String(user.adaptive_policy_version || "adaptive-av1-v1"),
      outputGenerationKey,
      state: verdict.resultPassed ? "processing" : "failed",
      encoder: user.media_fidelity_encoder_pass === "svt-av1" ? "libsvtav1" : "av1_nvenc",
      cq: Number.isFinite(Number(user.qual)) ? Number(user.qual) : null,
      preset: user.media_fidelity_encoder_pass === "svt-av1" ? "6" : "p7",
      sourceSizeBytes: sourceStat.size,
      outputSizeBytes: outputStat.size,
      completedAt: verdict.resultPassed ? null : new Date().toISOString(),
      error: verdict.error,
      failureCode: verdict.failureCode,
      failureStage: verdict.failureStage,
      failureDetail: verdict.failureDetail,
      failureRetryable: verdict.failureRetryable,
      comparisons: [{
        metric,
        model: metric === "xpsnr" ? "ffmpeg-xpsnr-final-output" : "vmaf_v0.6.1-final-output",
        modelVersion: metric === "xpsnr" ? "ffmpeg-8.1" : "v0.6.1",
        meanScore,
        threshold,
        passed: verdict.comparisonPassed,
        evidenceScope: Number.isInteger(sampleCount) && sampleCount > 0 ? "sampled-aggregate" : null,
        sampleCount: Number.isInteger(sampleCount) && sampleCount > 0 ? sampleCount : null,
        sampleDurationSeconds: Number.isFinite(sampleDurationSeconds) && sampleDurationSeconds > 0 ? sampleDurationSeconds : null,
      }],
      validation: {
        hdrMetadataPassed: av1Passed && hdrMetadataPassed,
        audioPassed,
        subtitlesPassed,
        // The dashboard knows four checks; a picture that ends early is a broken file, like a wrong duration.
        containerPassed: containerPassed && videoEnds.passed,
        details,
      },
    };
    await postJson(payload);
    if (verdict.resultPassed) {
      user.media_fidelity_pending_result = JSON.stringify(payload);
      user.media_fidelity_verification_version = FINAL_VERIFICATION_VERSION;
    }

    if (!verdict.resultPassed) {
      user.media_fidelity_failure_recorded = "true";
      user.media_fidelity_failure_code = verdict.failureCode;
      user.media_fidelity_failure_stage = verdict.failureStage;
      user.media_fidelity_failure_detail = verdict.failureDetail;
      user.media_fidelity_failure_retryable = "false";
      args.jobLog(`Media Fidelity rejected and recorded: ${user.media_fidelity_failure_code}; ${user.media_fidelity_failure_detail}`);
      // A measured quality miss with otherwise valid output is a safe retained
      // source, not a Tdarr execution failure. The dashboard already recorded
      // the bounded retry decision before this exit is taken.
      return finish(rejectionOutput(verdict, validationPassed));
    }
    args.jobLog(`Media Fidelity verified and recorded: ${metric.toUpperCase()} ${meanScore.toFixed(3)}; ${details}`);
    return finish(1);
  } catch (error) {
    const message = error && error.stack ? error.stack : String(error);
    user.media_fidelity_failure_recorded = "false";
    user.media_fidelity_failure_code = "quality-reporting-failed";
    user.media_fidelity_failure_stage = "Kwaliteitsrapportage";
    user.media_fidelity_failure_detail = message.slice(-2000);
    user.media_fidelity_failure_retryable = "true";
    args.jobLog(`Media Fidelity reporting failed; source is preserved: ${message}`);
    return finish(4);
  }
};

reportQuality.createWebhookRequest = createWebhookRequest;
reportQuality.rejectionOutput = rejectionOutput;
reportQuality.createQualityVerdict = createQualityVerdict;
reportQuality.qualityThreshold = qualityThreshold;
reportQuality.describeHdrPolicy = describeHdrPolicy;
reportQuality.postJsonWithRetry = postJsonWithRetry;
reportQuality.comparisonArguments = comparisonArguments;
reportQuality.bestAlignedSample = bestAlignedSample;
reportQuality.comparisonTiming = comparisonTiming;
reportQuality.validateComparisonFrames = validateComparisonFrames;
reportQuality.describeSampleCalibration = describeSampleCalibration;
reportQuality.compareFinalOutput = compareFinalOutput;
reportQuality.parseFinalScore = parseFinalScore;
reportQuality.meanMeasuredScore = meanMeasuredScore;
reportQuality.highestTimestamp = highestTimestamp;
reportQuality.readLastVideoTimestamp = readLastVideoTimestamp;
reportQuality.compareVideoEnds = compareVideoEnds;
reportQuality.sourceFingerprint = sourceFingerprint;
module.exports = reportQuality;
