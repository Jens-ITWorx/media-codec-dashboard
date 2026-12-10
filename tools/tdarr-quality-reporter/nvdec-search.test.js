const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const { installEncoderPass, useNvdecForQualitySearch, hasNvdecQualitySearch } = require("./install-preservation-flow");

const base = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-base-2026.30.js"), "utf8");
const marker = "media-fidelity-nvdec-search-2026.34";

// Runs the installed adaptive node with ffprobe and ab-av1 simulated and returns the ab-av1 arguments.
async function searchArgs({ pass = "", hdr = false } = {}) {
  const calls = [];
  const spawn = (command, commandArgs) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    calls.push({ command, args: commandArgs });
    queueMicrotask(() => {
      if (command.endsWith("ffprobe")) {
        child.stdout.emit("data", JSON.stringify({ streams: [{ codec_type: "video", pix_fmt: "yuv420p10le",
          color_transfer: hdr ? "smpte2084" : "bt709", color_primaries: hdr ? "bt2020" : "bt709", color_space: hdr ? "bt2020nc" : "bt709" }], frames: [] }));
      } else {
        child.stderr.emit("data", "crf 19 VMAF 96.13 predicted video stream size 310 MiB (74%)\n");
        child.stdout.emit("data", JSON.stringify({ type: "crf-search-done", crf: 19, vmaf: 96.13, xpsnr: 43, predicted_encode_percent: 74, predicted_encode_size: 1 }) + "\n");
      }
      child.emit("close", 0, null);
    });
    return child;
  };
  const fakeFs = { constants: { X_OK: 1 }, promises: { access: async () => {}, mkdir: async () => {} } };
  const module = { exports: null };
  const code = installEncoderPass(useNvdecForQualitySearch(base, "test"), "test");
  vm.runInNewContext(code, { module, require: name => name === "child_process" ? { spawn } : name === "fs" ? fakeFs : require(name), setTimeout, clearTimeout, console, process });
  const args = { inputFileObj: { _id: "/m/source.mkv", ffProbeData: { streams: [] } }, workDir: "/tmp/work", jobLog: () => {},
    variables: { user: pass ? { media_fidelity_encoder_pass: pass } : {} } };
  await module.exports(args);
  return calls.find(call => !call.command.endsWith("ffprobe"))?.args ?? [];
}

const decodesOnGpu = args => args.some((value, index) => value === "--enc-input" && args[index + 1] === "hwaccel=cuda");

test("the quality search decodes the source with NVDEC for every search kind", async () => {
  for (const options of [{}, { hdr: true }, { pass: "gpu-measure" }, { pass: "svt-av1" }]) {
    const args = await searchArgs(options);
    assert.ok(args.length > 0, JSON.stringify(options));
    assert.ok(decodesOnGpu(args), `no NVDEC for ${JSON.stringify(options)}`);
    assert.equal(args.filter(value => value === "--enc-input").length, 1);
  }
});

test("NVDEC changes nothing else in the search", async () => {
  const withNvdec = await searchArgs();
  const without = withNvdec.filter((value, index, all) => !(value === "--enc-input" || (index > 0 && all[index - 1] === "--enc-input")));
  const plain = installEncoderPass(base, "test");
  assert.ok(!plain.includes("'--enc-input'"));
  for (const flag of ["--encoder", "--preset", "--min-vmaf", "--min-crf", "--max-crf", "--min-samples", "--sample-duration"]) {
    assert.ok(without.includes(flag), flag);
  }
});

test("the NVDEC upgrade is idempotent and refuses a changed or unexpected adaptive node", () => {
  const once = useNvdecForQualitySearch(base, "test");
  assert.equal(once.split(marker).length, 2);
  assert.equal(useNvdecForQualitySearch(once, "test"), once);
  assert.throws(() => useNvdecForQualitySearch(once.replace("hwaccel=cuda", "hwaccel=vaapi"), "test"), /does not match this release/);
  assert.throws(() => useNvdecForQualitySearch(base.replace("if (isHdr) cliArgs.push('--xpsnr-pix-format'", "if (isHdr) cliArgs.push('--xpsnr-format'"), "test"), /cannot be applied safely/);
  const foreign = base.replace("    if (isHdr) cliArgs.push('--xpsnr-pix-format', 'yuv420p10le');", "    if (isHdr) cliArgs.push('--xpsnr-pix-format', 'yuv420p10le');\n    cliArgs.push('--enc-input', 'r=1');");
  assert.throws(() => useNvdecForQualitySearch(foreign, "test"), /cannot be applied safely/);
});

test("only a flow whose adaptive node carries the NVDEC search counts as current", () => {
  const flow = code => ({ flowPlugins: [{ id: "adaptiveVmafCq97", inputsDB: { code } }] });
  assert.equal(hasNvdecQualitySearch(flow(useNvdecForQualitySearch(base, "test"))), true);
  assert.equal(hasNvdecQualitySearch(flow(base)), false);
  assert.equal(hasNvdecQualitySearch(flow(`${marker} ${marker}`)), false);
  assert.equal(hasNvdecQualitySearch({ flowPlugins: [{ id: "other", inputsDB: { code: marker } }] }), false);
});
