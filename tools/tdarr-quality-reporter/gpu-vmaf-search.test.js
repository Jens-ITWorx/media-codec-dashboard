const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { installEncoderPass, useNvdecForQualitySearch } = require("./install-preservation-flow");
const { gpuVmafSearchMarker: marker, gpuVmafEditsFor, useGpuVmafForQualitySearch, hasGpuVmafQualitySearch } = require("./gpu-vmaf-search");

const base = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-base-2026.30.js"), "utf8");
const CUDA_FFMPEG = "/app/configs/vmaf-tools/ffmpeg-vmafcuda-n8.1/bin/ffmpeg";

// Runs the installed adaptive node with ffprobe and ab-av1 simulated; returns the ab-av1 call.
async function searchCall({ code, pass = "", hdr = false, cudaFfmpegPresent = true, pixFmt = "yuv420p10le", attempts = [], inheritedCuda = false } = {}) {
  const calls = [];
  const logs = [];
  const timers = [];
  let elapsed = 0;
  let attemptIndex = 0;
  const spawn = (command, commandArgs, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    calls.push({ command, args: commandArgs, env: options?.env || {} });
    queueMicrotask(() => {
      if (command.endsWith("ffprobe")) {
        child.stdout.emit("data", JSON.stringify({ streams: [{ codec_type: "video", pix_fmt: pixFmt,
          color_transfer: hdr ? "smpte2084" : "bt709", color_primaries: hdr ? "bt2020" : "bt709", color_space: hdr ? "bt2020nc" : "bt709" }], frames: [] }));
      } else if (attemptIndex < attempts.length) {
        const attempt = attempts[attemptIndex++];
        elapsed += attempt.elapsed || 0;
        for (const chunk of attempt.stderr || []) child.stderr.emit("data", chunk);
        if (attempt.json) child.stdout.emit("data", JSON.stringify(attempt.json) + "\n");
        child.emit("close", attempt.code ?? 1, attempt.signal ?? null);
        return;
      } else {
        child.stderr.emit("data", "crf 19 VMAF 96.13 predicted video stream size 310 MiB (74%)\n");
        child.stdout.emit("data", JSON.stringify({ type: "crf-search-done", crf: 19, vmaf: 96.13, xpsnr: 43, predicted_encode_percent: 74, predicted_encode_size: 1 }) + "\n");
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  const access = async file => { if (file === CUDA_FFMPEG && !cudaFfmpegPresent) throw new Error("ENOENT"); };
  const fakeFs = { constants: { X_OK: 1 }, promises: { access, mkdir: async () => {} } };
  const module = { exports: null };
  const modules = { child_process: { spawn }, fs: fakeFs, "node:perf_hooks": { performance: { now: () => elapsed } } };
  const timed = (fn, ms) => { timers.push(ms); return setTimeout(fn, ms); };
  const childProcess = { env: { ...process.env } };
  delete childProcess.env.AB_AV1_VMAF_CUDA_FFMPEG;
  if (inheritedCuda) childProcess.env.AB_AV1_VMAF_CUDA_FFMPEG = "inherited-setting";
  vm.runInNewContext(code, { module, require: name => modules[name] ?? require(name), setTimeout: timed, clearTimeout, console, process: childProcess });
  const args = { inputFileObj: { _id: "/m/source.mkv", ffProbeData: { streams: [] } }, workDir: "/tmp/work", jobLog: line => logs.push(line),
    variables: { user: pass ? { media_fidelity_encoder_pass: pass } : {} } };
  const result = await module.exports(args);
  const searches = calls.filter(call => !call.command.endsWith("ffprobe"));
  return { call: searches[0], searches, logs, timers, result };
}

const installed = () => installEncoderPass(useGpuVmafForQualitySearch(useNvdecForQualitySearch(base, "test"), "test"), "test");
const assertion = "ffmpeg: ../src/cuda/common.c:166: vmaf_cuda_buffer_alloc: Assertion '0' failed.";
const gpuAbort = { stderr: [assertion.slice(0, 28), assertion.slice(28)], elapsed: 60_000 };

test("an 8-bit SDR CUDA allocator abort retries CPU libvmaf once, preserving the search and its remaining pass budget", async () => {
  for (const pass of ["", "gpu-measure", "svt-av1"]) {
    const { searches, timers, logs, result } = await searchCall({ code: installed(), pixFmt: "yuv420p", pass, attempts: [gpuAbort], inheritedCuda: true });
    assert.equal(result.outputNumber, 1);
    assert.equal(searches.length, 2);
    const [first, second] = searches;
    assert.equal(first.command, second.command);
    assert.deepEqual(first.args, second.args);
    assert.ok(second.args.includes(pass === "svt-av1" ? "libsvtav1" : "av1_nvenc"));
    const { AB_AV1_VMAF_CUDA_FFMPEG, ...sameEnv } = first.env;
    assert.equal(AB_AV1_VMAF_CUDA_FFMPEG, CUDA_FFMPEG);
    assert.deepEqual({ ...second.env }, sameEnv);
    const budget = (pass === "svt-av1" ? 270 : 90) * 60_000;
    assert.deepEqual(timers.slice(-2), [budget, budget - gpuAbort.elapsed]);
    assert.equal(logs.filter(line => line.includes("eenmaal met CPU-libvmaf")).length, 1);
  }
});

test("recognizes the allocator error in structured ab-av1 output and stops on repeated failure", async () => {
  const failure = { json: { type: "crf-search-error", message: assertion.replace("'0'", "\u00600'") } };
  const { searches, result } = await searchCall({ code: installed(), pixFmt: "yuv420p", attempts: [failure, failure] });
  assert.equal(searches.length, 2);
  assert.equal(result.outputNumber, 4);
  assert.equal(result.variables.user.adaptive_vmaf_status, "error");
});

test("other errors, interrupted searches, XPSNR, 10-bit comparisons and exhausted budgets do not retry", async () => {
  for (const options of [
    { attempts: [{ stderr: ["NVENC: out of memory"] }] },
    { attempts: [{ stderr: [assertion.replace("166:", "167:")] }] },
    { attempts: [{ ...gpuAbort, signal: "SIGTERM" }] },
    { attempts: [{ ...gpuAbort, elapsed: 90 * 60_000 }] },
    { attempts: [gpuAbort], hdr: true },
    { attempts: [gpuAbort], pixFmt: "yuv420p10le" },
    { attempts: [gpuAbort], cudaFfmpegPresent: false },
  ]) {
    const { searches, result } = await searchCall({ code: installed(), pixFmt: "yuv420p", ...options });
    assert.equal(searches.length, 1, JSON.stringify(options));
    assert.equal(result.outputNumber, 4, JSON.stringify(options));
  }
  const unsuitable = { json: { type: "crf-search-error", message: "Geen geschikte CQ" } };
  const { searches, result } = await searchCall({ code: installed(), pixFmt: "yuv420p", attempts: [unsuitable] });
  assert.equal(searches.length, 1);
  assert.equal(result.outputNumber, 2);
});

test("the currently deployed 2026.37 adaptive node upgrades with the encoder-pass budget intact", () => {
  const old = gpuVmafEditsFor("2026.37").reduce((code, [before, after]) => code.replace(before, () => after), base);
  const deployed = installEncoderPass(useNvdecForQualitySearch(old, "test"), "test");
  const next = useGpuVmafForQualitySearch(deployed, "test");
  assert.equal(next, installed());
  assert.equal(useGpuVmafForQualitySearch(next, "test"), next);
  assert.equal(hasGpuVmafQualitySearch({ flowPlugins: [{ id: "adaptiveVmafCq97", inputsDB: { code: deployed } }] }), false);
});

test("every search kind runs the patched ab-av1 with VMAF on the GPU", async () => {
  for (const options of [{}, { hdr: true }, { pass: "gpu-measure" }, { pass: "svt-av1" }]) {
    const { call, logs } = await searchCall({ code: installed(), ...options });
    assert.ok(call, JSON.stringify(options));
    assert.ok(call.command.endsWith("/ab-av1-mfc-0.11.7.3"), call.command);
    assert.equal(call.env.AB_AV1_VMAF_CUDA_FFMPEG, CUDA_FFMPEG);
    assert.ok(call.env.XDG_CACHE_HOME && call.env.PATH, "existing environment kept");
    assert.ok(logs.some(line => line.includes("op de GPU")));
  }
});

test("without the libvmaf_cuda ffmpeg the search stays on the CPU", async () => {
  const { call, logs } = await searchCall({ code: installed(), cudaFfmpegPresent: false });
  assert.equal(call.env.AB_AV1_VMAF_CUDA_FFMPEG, undefined);
  assert.ok(logs.some(line => line.includes("op de CPU")));
});

test("the GPU VMAF upgrade leaves the search arguments unchanged", async () => {
  const withGpu = await searchCall({ code: installed() });
  const without = await searchCall({ code: installEncoderPass(useNvdecForQualitySearch(base, "test"), "test") });
  assert.equal(JSON.stringify(withGpu.call.args), JSON.stringify(without.call.args));
  assert.equal(without.call.env.AB_AV1_VMAF_CUDA_FFMPEG, undefined);
});

test("the GPU VMAF upgrade is idempotent and refuses a changed or unexpected adaptive node", () => {
  const once = useGpuVmafForQualitySearch(base, "test");
  assert.equal(once.split(marker).length, 2);
  assert.equal(useGpuVmafForQualitySearch(once, "test"), once);
  assert.throws(() => useGpuVmafForQualitySearch(once.replace("AB_AV1_VMAF_CUDA_FFMPEG: VMAF_CUDA_FFMPEG", "X: 1"), "test"), /does not match this release/);
  assert.throws(() => useGpuVmafForQualitySearch(base.replace("ab-av1-mfc-0.11.7.1", "ab-av1"), "test"), /cannot be applied safely/);
  assert.throws(() => useGpuVmafForQualitySearch(base.replace("XDG_CACHE_HOME: CACHE_DIR },", "XDG_CACHE_HOME: CACHE_DIR, AB_AV1_VMAF_CUDA_FFMPEG: 'x' },"), "test"), /cannot be applied safely/);
});

test("only a flow whose adaptive node carries the GPU VMAF search counts", () => {
  const flow = code => ({ flowPlugins: [{ id: "adaptiveVmafCq97", inputsDB: { code } }] });
  assert.equal(hasGpuVmafQualitySearch(flow(useGpuVmafForQualitySearch(base, "test"))), true);
  assert.equal(hasGpuVmafQualitySearch(flow(base)), false);
  assert.equal(hasGpuVmafQualitySearch({ flowPlugins: [{ id: "other", inputsDB: { code: marker } }] }), false);
});

test("a flow with the 2026.36 GPU search is upgraded to ab-av1 0.11.7.3, which keeps 10-bit on the CPU", async () => {
  const release36 = gpuVmafEditsFor("2026.36").reduce((updated, [before, after]) => updated.replace(before, after), base);
  assert.ok(release36.includes("ab-av1-mfc-0.11.7.2") && release36.includes("media-fidelity-gpu-vmaf-search-2026.36"));
  const upgraded = useGpuVmafForQualitySearch(release36, "test");
  assert.equal(upgraded, useGpuVmafForQualitySearch(base, "test"));
  assert.ok(!upgraded.includes("0.11.7.2") && !upgraded.includes("2026.36"));
  assert.equal(useGpuVmafForQualitySearch(upgraded, "test"), upgraded);
  const { call, logs } = await searchCall({ code: installEncoderPass(useNvdecForQualitySearch(upgraded, "test"), "test") });
  assert.ok(call.command.endsWith("/ab-av1-mfc-0.11.7.3"));
  assert.ok(logs.some(line => line.includes("8-bit op de GPU")));
  assert.throws(() => useGpuVmafForQualitySearch(release36.replace("AB_AV1_VMAF_CUDA_FFMPEG: VMAF_CUDA_FFMPEG", "X: 1"), "test"), /cannot be upgraded safely/);
  assert.equal(hasGpuVmafQualitySearch({ flowPlugins: [{ id: "adaptiveVmafCq97", inputsDB: { code: release36 } }] }), false);
});
