const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { addEncoderPassBranch, hasEncoderPassBranch, installEncoderPass } = require("./install-preservation-flow");
const { preservationRunId } = require("./report-preserved");

const base = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-base-2026.30.js"), "utf8");
const hook = fs.readFileSync(path.join(__dirname, "adaptive-retry-hook.js"), "utf8");

// Runs the patched adaptive node with ffprobe and ab-av1 simulated.
async function runAdaptive({ pass = "", predictedPercent = 74, hdr = false, tenBit = true } = {}) {
  const calls = [];
  const spawn = (command, commandArgs) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    calls.push({ command, args: commandArgs });
    queueMicrotask(() => {
      if (command.endsWith("ffprobe")) {
        child.stdout.emit("data", JSON.stringify({ streams: [{ codec_type: "video", pix_fmt: tenBit ? "yuv420p10le" : "yuv420p",
          color_transfer: hdr ? "smpte2084" : "bt709", color_primaries: hdr ? "bt2020" : "bt709", color_space: hdr ? "bt2020nc" : "bt709" }], frames: [] }));
      } else {
        child.stderr.emit("data", `crf 19 VMAF 96.13 predicted video stream size 310 MiB (${predictedPercent}%)\n`);
        child.stdout.emit("data", JSON.stringify({ type: "crf-search-done", crf: 19, vmaf: 96.13, predicted_encode_percent: predictedPercent, predicted_encode_size: 1 }) + "\n");
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  const fakeFs = { constants: { X_OK: 1 }, promises: { access: async () => {}, mkdir: async () => {} } };
  const module = { exports: null };
  vm.runInNewContext(installEncoderPass(base, "test"), { module, require: name => name === "child_process" ? { spawn } : name === "fs" ? fakeFs : require(name), setTimeout, clearTimeout, console, process });
  const args = { inputFileObj: { _id: "/m/source.mkv", ffProbeData: { streams: [] } }, workDir: "/tmp/work", jobLog: () => {},
    variables: { user: pass ? { media_fidelity_encoder_pass: pass } : {} } };
  const result = await module.exports(args);
  const search = calls.find(call => !call.command.endsWith("ffprobe"));
  return { result, user: args.variables.user, searchArgs: search?.args ?? [] };
}

test("an SVT-AV1 pass searches and encodes on four CPU threads with unchanged quality targets", async () => {
  const { result, user, searchArgs } = await runAdaptive({ pass: "svt-av1" });
  assert.equal(result.outputNumber, 1);
  const value = flag => searchArgs[searchArgs.indexOf(flag) + 1];
  assert.equal(value("--encoder"), "libsvtav1");
  assert.equal(value("--preset"), "6");
  assert.equal(value("--svt"), "lp=4");
  assert.equal(value("--crf-increment"), "1");
  assert.equal(value("--min-vmaf"), "96");
  assert.equal(value("--max-encoded-percent"), "100");
  assert.ok(!searchArgs.includes("rc=vbr"));
  assert.equal(user.qual, "19");
  assert.match(user.adaptive_video_args, /-pix_fmt yuv420p10le/);
  const evidence = JSON.parse(user.adaptive_quality_evidence);
  assert.equal(evidence.encoderPass, "svt-av1");
  assert.equal(evidence.encoder, "libsvtav1");
  assert.deepEqual([evidence.cqMin, evidence.cqMax, evidence.maximumSourcePercent], [1, 55, 100]);
  assert.equal(value("--min-crf"), "1");
});

test("a GPU measurement searches without the size cap and never encodes above the source size", async () => {
  const over = await runAdaptive({ pass: "gpu-measure", predictedPercent: 124 });
  const value = flag => over.searchArgs[over.searchArgs.indexOf(flag) + 1];
  assert.equal(value("--encoder"), "av1_nvenc");
  assert.equal(value("--max-encoded-percent"), "1000");
  assert.equal(over.result.outputNumber, 2);
  assert.equal(over.user.adaptive_vmaf_status, "unsuitable");
  const evidence = JSON.parse(over.user.adaptive_quality_evidence);
  assert.equal(evidence.encoderPass, "gpu-measure");
  assert.deepEqual(evidence.observations, [{ cq: 19, score: 96.13, predictedSourcePercent: 124 }]);
  // A measurement that now fits below the source simply encodes as usual.
  assert.equal((await runAdaptive({ pass: "gpu-measure", predictedPercent: 88 })).result.outputNumber, 1);
});

test("without a pass the adaptive search is unchanged, and a pass refuses HDR sources", async () => {
  const normal = await runAdaptive({ predictedPercent: 80 });
  const value = flag => normal.searchArgs[normal.searchArgs.indexOf(flag) + 1];
  assert.equal(value("--encoder"), "av1_nvenc");
  assert.equal(value("--max-encoded-percent"), "100");
  assert.match(normal.user.adaptive_video_args, /-pix_fmt p010le/);
  assert.equal(JSON.parse(normal.user.adaptive_quality_evidence).encoderPass, undefined);
  assert.equal((await runAdaptive({ pass: "svt-av1", hdr: true })).result.outputNumber, 4);
  assert.equal((await runAdaptive({ pass: "unknown", predictedPercent: 80 })).searchArgs.includes("av1_nvenc"), true);
});

const withoutFallbackGuard = code => code.replace("    // An SVT-AV1 encode error must end in the failure report, never in the Flow's preset-10 CPU fallback.\n    if (SVT_PASS) setUserVariable('fallbackToCPUEncoding', 'false');\n", "");

test("an SVT-AV1 pass switches off the Flow's CPU fallback; other runs leave it alone", async () => {
  assert.equal((await runAdaptive({ pass: "svt-av1" })).user.fallbackToCPUEncoding, "false");
  assert.equal((await runAdaptive({ pass: "gpu-measure", predictedPercent: 88 })).user.fallbackToCPUEncoding, undefined);
  assert.equal((await runAdaptive({ predictedPercent: 80 })).user.fallbackToCPUEncoding, undefined);
});

test("installed 2026.31 and 2026.32 passes upgrade in place to this release", () => {
  const current = installEncoderPass(base, "test");
  const floor = withoutFallbackGuard(current).replace("// media-fidelity-encoder-pass-2026.33\n", "// media-fidelity-encoder-pass-2026.32\n");
  assert.notEqual(floor, current);
  assert.equal(installEncoderPass(floor, "test"), current);
  const previous = floor.replace("// media-fidelity-encoder-pass-2026.32\n", "// media-fidelity-encoder-pass-2026.31\n")
    .replace("SVT_PASS ? [1, 55] : [MIN_CQ, MAX_CQ]", "SVT_PASS ? [10, 55] : [MIN_CQ, MAX_CQ]");
  assert.notEqual(previous, current);
  assert.equal(installEncoderPass(previous, "test"), current);
  assert.throws(() => installEncoderPass(previous.replace("SVT_PASS ? [10, 55]", "SVT_PASS ? [12, 55]"), "test"), /does not match 2026\.31/);
});

test("the encoder pass patch is idempotent and refuses a partially changed adaptive node", () => {
  const once = installEncoderPass(base, "test");
  assert.equal(installEncoderPass(once, "test"), once);
  assert.throws(() => installEncoderPass(once.replace("'--svt', 'lp=4'", "'--svt', 'lp=12'"), "test"), /does not match this release/);
  assert.throws(() => installEncoderPass(base.replace("const MAX_ENCODED_PERCENT = 100; // media-fidelity-positive-savings-search-2026.21", "const MAX_ENCODED_PERCENT = 100;"), "test"), /cannot be applied safely/);
});

function flowFixture() {
  return {
    name: "test",
    flowPlugins: [
      { id: "adaptiveVmafCq97", pluginName: "customFunction" },
      { id: "gpu", pluginName: "checkFlowVariable" },
      { id: "nvencArgs", pluginName: "ffmpegCommandCustomArguments", inputsDB: { outputArguments: "-cq {{{args.variables.user.qual}}} -xerror" } },
      { id: "container", pluginName: "ffmpegCommandSetContainer" },
    ],
    flowEdges: [
      { source: "adaptiveVmafCq97", sourceHandle: "1", target: "gpu" },
      { source: "nvencArgs", sourceHandle: "1", target: "container" },
    ],
  };
}

test("the SVT-AV1 branch sits between the adaptive node and the worker checks and joins the shared container step", () => {
  const flow = addEncoderPassBranch(flowFixture());
  const edge = (source, handle) => flow.flowEdges.filter(item => item.source === source && item.sourceHandle === handle).map(item => item.target);
  assert.deepEqual(edge("adaptiveVmafCq97", "1"), ["mediaFidelityEncoderPassCheck"]);
  assert.deepEqual(edge("mediaFidelityEncoderPassCheck", "1"), ["mediaFidelitySvtEncoder"]);
  assert.deepEqual(edge("mediaFidelityEncoderPassCheck", "2"), ["gpu"]);
  assert.deepEqual(edge("mediaFidelitySvtArguments", "1"), ["container"]);
  const svt = flow.flowPlugins.find(plugin => plugin.id === "mediaFidelitySvtArguments").inputsDB.outputArguments;
  assert.match(svt, /-crf \{\{\{args\.variables\.user\.qual\}\}\} -preset 6 -svtav1-params lp=4/);
  assert.equal(svt.split(" ").filter(token => token === "-xerror").length, 1);
  assert.match(svt, /-fps_mode:v passthrough/);
  assert.ok(svt.includes("{{{args.variables.user.media_fidelity_empty_output_guard}}}"));
  assert.equal(hasEncoderPassBranch(flow), true);
  assert.deepEqual(addEncoderPassBranch(structuredClone(flow)).flowEdges.length, flow.flowEdges.length);
  const changed = structuredClone(flow);
  changed.flowPlugins.find(plugin => plugin.id === "mediaFidelitySvtArguments").inputsDB.outputArguments = "-crf 20";
  assert.equal(hasEncoderPassBranch(changed), false);
  assert.equal(hasEncoderPassBranch(flowFixture()), false);
});

function hookHarness(plans, { outputNumber = 1, qual = "19" } = {}) {
  let requests = 0;
  const fakeFs = { promises: { stat: async () => ({ size: 1000, mtimeMs: 1, ino: 2 }) },
    readFileSync: file => file.endsWith("secret") ? "secret" : "http://localhost/api/webhooks/tdarr-quality" };
  const transport = { request: (url, config, callback) => {
    const req = new EventEmitter();
    req.destroy = error => req.emit("error", error);
    req.end = () => {
      const plan = plans[Math.min(requests++, plans.length - 1)];
      queueMicrotask(() => { const res = new EventEmitter(); res.statusCode = plan.status || 200; callback(res); res.emit("data", JSON.stringify(plan)); res.emit("end"); });
    };
    return req;
  } };
  const args = { variables: { user: { media_fidelity_quality_retry: "stale" } }, originalLibraryFile: { _id: "/s.mkv" }, inputFileObj: { _id: "/s.mkv" }, jobLog: () => {} };
  const module = { exports: async () => { args.variables.user.qual = qual; return { outputNumber, variables: args.variables, outputFileObj: args.inputFileObj }; } };
  vm.runInNewContext(hook, { module, require: name => name === "fs" ? fakeFs : name === "http" ? transport : require(name), URL, Buffer, Date, setTimeout, clearTimeout });
  return { run: () => module.exports(args), user: args.variables.user, requests: () => requests };
}

test("the retry hook runs a planned encoder pass outside the CQ chain and re-confirms it before encoding", async () => {
  const pass = { attempt: 1, parentRunId: null, cq: null, mode: "svt-av1" };
  assert.equal((await hookHarness([pass], { qual: "4" }).run()).outputNumber, 1);
  const ok = hookHarness([pass]);
  assert.equal((await ok.run()).outputNumber, 1);
  assert.equal(ok.user.media_fidelity_encoder_pass, "svt-av1");
  assert.equal(ok.user.media_fidelity_quality_retry, undefined);
  assert.equal(ok.requests(), 2);
  const measured = hookHarness([{ ...pass, mode: "gpu-measure" }], { outputNumber: 2 });
  assert.equal((await measured.run()).outputNumber, 2);
  assert.equal(measured.requests(), 1);
  for (const [plans, options] of [
    [[{ ...pass, mode: "x264" }], {}], [[{ ...pass, attempt: 2 }], {}], [[{ ...pass, cq: 30 }], {}],
    [[pass, { status: 409 }], {}], [[pass], { qual: "60" }],
  ]) assert.equal((await hookHarness(plans, options).run()).outputNumber, 4);
  const normal = hookHarness([{ attempt: 1, parentRunId: null, cq: null }]);
  assert.equal((await normal.run()).outputNumber, 1);
  assert.equal(normal.user.media_fidelity_encoder_pass, "");
});

test("a pass that keeps the original gets its own preservation run id", () => {
  const stat = { mtimeMs: 1, size: 2 };
  const original = preservationRunId("/m/a.mkv", stat, "quality-size-tradeoff");
  assert.equal(preservationRunId("/m/a.mkv", stat, "quality-size-tradeoff", null, ""), original);
  const measured = preservationRunId("/m/a.mkv", stat, "quality-size-tradeoff", null, "gpu-measure");
  const svt = preservationRunId("/m/a.mkv", stat, "quality-size-tradeoff", null, "svt-av1");
  assert.equal(new Set([original, measured, svt]).size, 3);
});
