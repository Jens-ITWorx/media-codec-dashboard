const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { installAdaptiveRetryHook, installAttachmentGuard } = require("./install-preservation-flow");
const { emptySubtitleGuardMarker: marker, allowEmptySubtitleStreams, hasEmptySubtitleGuard } = require("./empty-subtitle-guard");

const retryHook = fs.readFileSync(path.join(__dirname, "adaptive-retry-hook.js"), "utf8");
const base = "module.exports = async (args) => ({ outputNumber: 1, outputFileObj: args.inputFileObj, variables: args.variables });";

// The adaptive node as installed: base, attachment guard, quality retry hook.
const installed = () => installAdaptiveRetryHook(installAttachmentGuard(base, "test"), "test");

async function guardFor(code, streams) {
  const module = { exports: {} };
  new Function("module", "require", code.slice(0, code.search(/^\/\/ media-fidelity-quality-retry-/m)))(module, require);
  const logs = [];
  const args = { inputFileObj: { _id: "/mnt/media/a.mkv", ...(streams ? { ffProbeData: { streams } } : {}) }, variables: { user: {} }, jobLog: line => logs.push(line) };
  const result = await module.exports(args);
  assert.equal(result.outputNumber, 1);
  return { guard: args.variables.user.media_fidelity_empty_output_guard, logs };
}

test("subtitle tracks drop the empty-stream stop, other sources keep it", async () => {
  const code = allowEmptySubtitleStreams(installed(), "test");
  assert.equal((await guardFor(code, [{ codec_type: "video" }, { codec_type: "audio" }])).guard, "-abort_on empty_output_stream");
  const withSubtitles = await guardFor(code, [{ codec_type: "video" }, { codec_type: "audio" }, { codec_type: "subtitle" }, { codec_type: "subtitle" }]);
  assert.equal(withSubtitles.guard, "");
  assert.ok(withSubtitles.logs.some(line => line.includes("ondertitelsporen")));
  assert.equal((await guardFor(code, [{ codec_type: "video" }, { codec_type: "subtitle" }, { codec_type: "attachment" }])).guard, "");
  assert.equal((await guardFor(code, null)).guard, "-abort_on empty_output_stream");
});

test("the hook sits directly before the attachment guard and the node stays installable", () => {
  const code = allowEmptySubtitleStreams(installed(), "test");
  assert.ok(code.indexOf(marker) < code.indexOf("// media-fidelity-attachment-guard-2026.28"));
  assert.ok(code.trimEnd().endsWith(retryHook.trim()));
  // The retry-hook installer, which also checks the attachment guard, accepts the result unchanged.
  assert.equal(installAdaptiveRetryHook(code, "test"), code);
  assert.equal(allowEmptySubtitleStreams(code, "test"), code);
  const flow = c => ({ flowPlugins: [{ id: "adaptiveVmafCq97", inputsDB: { code: c } }] });
  assert.equal(hasEmptySubtitleGuard(flow(code)), true);
  assert.equal(hasEmptySubtitleGuard(flow(installed())), false);
  // Without an attachment guard yet, the hook goes before the retry hook and the guard is added after it.
  const fresh = installAdaptiveRetryHook(allowEmptySubtitleStreams(base, "test"), "test");
  assert.ok(fresh.indexOf(marker) < fresh.indexOf("// media-fidelity-attachment-guard-2026.28"));
});

test("a changed or misplaced hook is refused", () => {
  const code = allowEmptySubtitleStreams(installed(), "test");
  assert.throws(() => allowEmptySubtitleStreams(code.replace("codec_type === 'subtitle'", "codec_type === 'data'"), "test"), /does not match/);
  assert.throws(() => allowEmptySubtitleStreams(`${code}\n// ${marker}`, "test"), /multiple/);
  assert.throws(() => allowEmptySubtitleStreams(installed().replace(base, `${base}\nconst adaptiveBeforeSubtitleGuard = 1;`), "test"), /malformed/);
});
