const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  addFinalQualitySafetyMargin,
  alignComparisonCalibration,
  assertNoActiveWorkers,
  enableHdr10Fallback,
  extendAdaptiveAnalysisBudget,
  installAdaptiveRetryHook,
  isReady,
  normalizeContradictorySdrColor,
  requireOnlyMeaningfulContentLight,
} = require("./install-preservation-flow");

const currentRetryHook = fs.readFileSync(path.join(__dirname, "adaptive-retry-hook.js"), "utf8");
const legacyRetryHook = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-retry-hook-2026.18.js"), "utf8");
const deployedLegacyRetryHook = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-retry-hook-2026.18-bluray-hdr10.js"), "utf8");
const qualitySearchLegacyRetryHook = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-retry-hook-2026.18-quality-search.js"), "utf8");
const previousRetryHook = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-retry-hook-2026.23.js"), "utf8");
const passRetryHook = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-retry-hook-2026.31.js"), "utf8");
const rawSecretRetryHook = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-retry-hook-2026.32-raw-secret.js"), "utf8");

test("replaces every released legacy retry hook instead of appending a duplicate wrapper", () => {
  const base = "module.exports = async (args) => ({ outputNumber: 1, variables: args.variables });";

  for (const hook of [legacyRetryHook, deployedLegacyRetryHook, qualitySearchLegacyRetryHook, previousRetryHook, passRetryHook, rawSecretRetryHook]) {
    const upgraded = installAdaptiveRetryHook(`${base}\n${hook}`, "legacy flow");

    assert.equal((upgraded.match(/media-fidelity-quality-retry-2026\.32/g) || []).length, 1);
    assert.doesNotMatch(upgraded, /media-fidelity-quality-retry-2026\.(18|23|31)/);
    assert.doesNotThrow(() => new Function("module", "require", upgraded));
    assert.equal(installAdaptiveRetryHook(upgraded, "legacy flow"), upgraded);
  }
});

test("refuses ambiguous or malformed installed retry hook states", () => {
  const base = "module.exports = async (args) => ({ outputNumber: 1, variables: args.variables });";

  assert.throws(
    () => installAdaptiveRetryHook(`${base}\n// media-fidelity-quality-retry-legacy`, "unknown flow"),
    /unrecognized quality retry marker/,
  );
  assert.throws(
    () => installAdaptiveRetryHook(`${base}\n${currentRetryHook.replace("2026.32", "2026.99")}`, "future flow"),
    /unsupported quality retry marker 2026\.99/,
  );
  assert.throws(
    () => installAdaptiveRetryHook(`${base}\n${legacyRetryHook}\n${currentRetryHook}`, "duplicate flow"),
    /multiple quality retry markers/,
  );
  assert.throws(
    () => installAdaptiveRetryHook(`${base}\n// media-fidelity-quality-retry-2026.18\nmodule.exports = async () => {};`, "malformed flow"),
    /does not match supported 2026\.18 wrapper/,
  );
  assert.throws(
    () => installAdaptiveRetryHook(`${base}\n${legacyRetryHook}\nconst additionalSafetyGate = { enabled: true };`, "suffixed flow"),
    /does not match supported 2026\.18 wrapper/,
  );
  assert.throws(
    () => installAdaptiveRetryHook(`${base}\n${currentRetryHook.replace("request.end(body);", "request.end(body + 'tampered');")}`, "tampered flow"),
    /does not match supported 2026\.32 wrapper/,
  );
});
const qualityReporter = require("./report-quality");
test("Flow fingerprints ignore object-key order but retain code, wiring and plugin order", () => {
  const { fingerprint, inspectFlowContract } = require("./inspect-flow-contract");
  const first = { _id: "test", flowEdges: [], flowPlugins: [{ id: "adaptiveVmafCq97", inputsDB: { code: "original" } }] };
  const reordered = { flowPlugins: [{ inputsDB: { code: "original" }, id: "adaptiveVmafCq97" }], flowEdges: [], _id: "test" };
  assert.equal(fingerprint(first), fingerprint(reordered));
  assert.notEqual(fingerprint(first), fingerprint({ ...first, flowEdges: [{ source: "changed" }] }));
  const contract = inspectFlowContract(first);
  assert.equal(contract.readyForCurrentInstaller, false);
  assert.equal(contract.nodes[0].codeSha256, fingerprint("original"));
  assert.equal(contract.nodes[1].enabled, false);
  assert.equal(contract.diagnosticVersion, "tdarr-flow-contract-diagnostic-2026.10");
  assert.equal(contract.fingerprintAlgorithm, "sha256-canonical-json-v1");
  assert.deepEqual(contract.adaptiveMarkers, []);
  assert.equal(contract.reporterVersion, null);
  assert.doesNotMatch(JSON.stringify(contract), /original|inputsDB/);
  const versioned = inspectFlowContract({
    _id: "versioned",
    flowPlugins: [
      { id: "adaptiveVmafCq97", inputsDB: { code: "// media-fidelity-quality-search-2026.22\n// media-fidelity-final-quality-margin-2026.24" } },
      { id: "reportMediaFidelityQuality", inputsDB: { code: 'const REPORTER_VERSION = "media-fidelity-reporter-2026.11";' } },
    ],
  });
  assert.deepEqual(versioned.adaptiveMarkers, ["media-fidelity-final-quality-margin-2026.24", "media-fidelity-quality-search-2026.22"]);
  assert.equal(versioned.reporterVersion, "media-fidelity-reporter-2026.11");
});
test("source generation fingerprint changes when the same media path is switched", () => {
  const os = require("node:os");
  const quality = require("./report-quality");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mcd-source-generation-"));
  const source = path.join(directory, "source.mkv");
  try {
    fs.writeFileSync(source, "synthetic-source-generation-one");
    const first = quality.sourceFingerprint(source, fs.statSync(source));
    assert.equal(quality.sourceFingerprint(source, fs.statSync(source)), first);
    fs.writeFileSync(source, "synthetic-source-generation-two-with-different-size");
    assert.notEqual(quality.sourceFingerprint(source, fs.statSync(source)), first);
    assert.throws(() => quality.sourceFingerprint(source, null), /identity is incomplete/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test("encode stops on packet errors and refuses empty video even when audio was muxed", () => {
  const { alignEncodeFailureHandling, hasSafeEncodeFailureHandling } = require("./install-preservation-flow");
  const make = extra => ({ name: "test", flowPlugins: [{ pluginName: "ffmpegCommandCustomArguments", inputsDB: {
    inputArguments: "-hwaccel cuda", outputArguments: `-cq {{{args.variables.user.qual}}} -fps_mode:v passthrough${extra}`,
  } }] });
  const flow = make("");
  assert.equal(hasSafeEncodeFailureHandling(flow), false);
  alignEncodeFailureHandling(flow);
  assert.match(flow.flowPlugins[0].inputsDB.outputArguments, /-xerror \{\{\{args\.variables\.user\.media_fidelity_empty_output_guard\}\}\}$/);
  assert.equal(flow.flowPlugins[0].inputsDB.inputArguments, "-hwaccel cuda");
  assert.equal(hasSafeEncodeFailureHandling(flow), true);
  const once = JSON.stringify(flow);
  alignEncodeFailureHandling(flow);
  assert.equal(JSON.stringify(flow), once);
  // A literal guard from an older install becomes the attachment-aware variable.
  const literal = make(" -xerror -abort_on empty_output_stream");
  alignEncodeFailureHandling(literal);
  assert.equal(literal.flowPlugins[0].inputsDB.outputArguments, flow.flowPlugins[0].inputsDB.outputArguments);
  for (const extra of [" -noxerror", " -abort_on empty_output", " -abort_on empty_output_stream -abort_on empty_output_stream",
    " -abort_on empty_output_stream {{{args.variables.user.media_fidelity_empty_output_guard}}}",
    " {{{args.variables.user.media_fidelity_empty_output_guard}}} {{{args.variables.user.media_fidelity_empty_output_guard}}}"]) {
    assert.throws(() => alignEncodeFailureHandling(make(extra)), /conflicting/);
    assert.equal(hasSafeEncodeFailureHandling(make(extra)), false);
  }
});
test("quality failures show measured sample-to-final differences without inventing a cause", () => {
  const detail = qualityReporter.describeSampleCalibration("vmaf", { adaptive_vmaf: "95.49" }, 92.331);
  assert.match(detail, /proefmeting=95.490; eindmeting=92.331; verschil=-3.159/);
  assert.equal(qualityReporter.describeSampleCalibration("vmaf", {}, 92.331), "");
  assert.equal(qualityReporter.describeSampleCalibration("vmaf", { adaptive_vmaf: null }, 92.331), "");
  assert.match(qualityReporter.describeSampleCalibration("xpsnr", { adaptive_xpsnr: "41.7", adaptive_vmaf: "98" }, 41.2), /proefmeting=41.700/);
});
test("full NVENC encode preserves frames just like ab-av1 samples", () => {
  const { alignNvencFrameCadence, hasAlignedNvencFrameCadence } = require("./install-preservation-flow");
  const make = extra => ({ name: "test", flowPlugins: [{ pluginName: "ffmpegCommandCustomArguments", inputsDB: {
    inputArguments: "-hwaccel cuda", outputArguments: `-cq {{{args.variables.user.qual}}} -preset p7 ${extra}`,
  } }] });
  const flow = make("");
  const before = flow.flowPlugins[0].inputsDB.outputArguments;
  assert.equal(hasAlignedNvencFrameCadence(flow), false);
  alignNvencFrameCadence(flow);
  assert.equal(flow.flowPlugins[0].inputsDB.outputArguments, `${before} -fps_mode:v passthrough`);
  assert.equal(flow.flowPlugins[0].inputsDB.inputArguments, "-hwaccel cuda");
  assert.equal(hasAlignedNvencFrameCadence(flow), true);
  const once = JSON.stringify(flow);
  alignNvencFrameCadence(flow);
  assert.equal(JSON.stringify(flow), once);
  for (const extra of ["-fps_mode cfr", "-vsync 1", "-r 24", "-r:v 25", "-fps_mode passthrough -fps_mode:v passthrough"]) {
    assert.throws(() => alignNvencFrameCadence(make(extra)), /conflicting/);
    assert.equal(hasAlignedNvencFrameCadence(make(extra)), false);
  }
  assert.throws(() => alignNvencFrameCadence({ name: "unknown", flowPlugins: [] }), /expected one/);
});
const timing = qualityReporter.comparisonTiming(...Array(2).fill({ avg_frame_rate: "24000/1001", r_frame_rate: "24000/1001", start_time: "0" }));
test("frame alignment retains absolute timestamps and selects identical integer frame windows", () => {
  const args = qualityReporter.comparisonArguments("source", "output", "vmaf", 775.5776, 8, 0, 0, "yuv420p10le", timing);
  assert.ok(args.includes("-copyts"));
  assert.equal(args.filter(value => value === "-seek_timestamp").length, 2);
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.match(filter, /settb=expr=1001\/24000/);
  assert.equal((filter.match(/trim=start_pts=18596:end_pts=18787/g) || []).length, 2);
  assert.doesNotMatch(filter, /PTS-STARTPTS|fps=/);
});
test("ambiguous or changed frame rates fail closed", () => {
  const video = { avg_frame_rate: "24000/1001", r_frame_rate: "24000/1001", start_time: "0" };
  for (const other of [{ ...video, avg_frame_rate: "25/1" }, { ...video, r_frame_rate: "30/1" }, { ...video, avg_frame_rate: "0/0" }, { ...video, start_time: undefined }]) {
    assert.throws(() => qualityReporter.comparisonTiming(video, other), /frame rates|timestamp origin/);
  }
  // A real constant 25 fps MP4 whose container average is computed from
  // 33792 frames over 1351.701 s (Zorro S02E09) is aligned on its base rate.
  const mp4 = { avg_frame_rate: "11264000/450567", r_frame_rate: "25/1", start_time: "0" };
  const mkv = { avg_frame_rate: "25/1", r_frame_rate: "25/1", start_time: "0" };
  assert.deepEqual(qualityReporter.comparisonTiming(mp4, mkv), { fps: 25, timebase: "1/25", sourceStart: 0, outputStart: 0 });
  // A 1% average difference is a different cadence, not container drift.
  assert.throws(() => qualityReporter.comparisonTiming({ ...mp4, avg_frame_rate: "2475/100" }, mkv), /frame rates/);
  assert.throws(() => qualityReporter.comparisonTiming(mp4, { ...mkv, r_frame_rate: "50/1" }), /frame rates/);
});
test("a low sample is re-measured one frame earlier and later, and only a better aligned score counts", async () => {
  const runFor = (scores) => async (shift) => { if (!(shift in scores)) throw new Error("Unreliable dist frame alignment"); return scores[shift]; };
  // Correctly aligned and above target: no extra runs.
  const calls = [];
  assert.deepEqual(await qualityReporter.bestAlignedSample(async (shift) => { calls.push(shift); return 96.2; }, 95), { score: 96.2, shift: 0 });
  assert.deepEqual(calls, [0]);
  // One frame off after a source timestamp jump: the shifted window is the real score.
  assert.deepEqual(await qualityReporter.bestAlignedSample(runFor({ 0: 43.7, "-1": 41.0, 1: 96.1 }), 95), { score: 96.1, shift: 1 });
  // A genuinely poor encode stays poor at every offset and keeps its own score.
  assert.deepEqual(await qualityReporter.bestAlignedSample(runFor({ 0: 91.2, "-1": 70.4, 1: 69.8 }), 95), { score: 91.2, shift: 0 });
  // A shifted window that fails its frame check is ignored.
  assert.deepEqual(await qualityReporter.bestAlignedSample(runFor({ 0: 60.0 }), 95), { score: 60.0, shift: 0 });
  // Without a target (direct callers), nothing is re-measured.
  assert.deepEqual(await qualityReporter.bestAlignedSample(runFor({ 0: 10 }), NaN), { score: 10, shift: 0 });
});

test("a local block after the retry hook survives an upgrade, unchanged and only once", () => {
  const { installedLocalBlock } = require("./install-preservation-flow");
  const base = "module.exports = async (args) => ({ outputNumber: 1, variables: args.variables });";
  const block = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-local-block-20261128.js"), "utf8").trim();
  const upgraded = installAdaptiveRetryHook(`${base}\n${rawSecretRetryHook}\n\n${block}`, "live flow");
  assert.ok(upgraded.startsWith(base) && upgraded.endsWith(`\n${currentRetryHook.trimEnd()}\n\n${block}\n`));
  assert.equal(upgraded.split("// media-fidelity-quality-retry-").length, 2);
  assert.equal(installAdaptiveRetryHook(upgraded, "live flow"), upgraded);
  assert.equal(installedLocalBlock(upgraded), block);
  assert.equal(installedLocalBlock(`${base}\n${currentRetryHook}`), "");
  // Anything else after the hook is still unknown code.
  assert.throws(() => installAdaptiveRetryHook(`${base}\n${rawSecretRetryHook}\n// other`, "live flow"), /does not match supported/);
});

test("interlaced sources reported at field rate decode to half the frames on both sides", () => {
  const frames = (count) => Array.from({ length: count }, (_, index) => index);
  assert.doesNotThrow(() => qualityReporter.validateComparisonFrames({ ref: frames(200), dist: frames(200) }, 400, true));
  assert.throws(() => qualityReporter.validateComparisonFrames({ ref: frames(200), dist: frames(200) }, 400), /Unreliable/);
  assert.throws(() => qualityReporter.validateComparisonFrames({ ref: frames(400), dist: frames(200) }, 400, true), /Unreliable dist/);
  const video = { avg_frame_rate: "50/1", r_frame_rate: "50/1", start_time: "0" };
  assert.equal(qualityReporter.comparisonTiming({ ...video, field_order: "tt" }, video).interlaced, true);
  assert.equal("interlaced" in qualityReporter.comparisonTiming({ ...video, field_order: "progressive" }, video), false);
});

test("a variable frame-rate mode set in Tdarr is kept: it also never invents or duplicates frames", () => {
  const { alignNvencFrameCadence, hasAlignedNvencFrameCadence } = require("./install-preservation-flow");
  const outputArguments = "-cq {{{args.variables.user.qual}}} -fps_mode:v vfr";
  const flow = { name: "test flow", flowPlugins: [{ id: "nvenc", pluginName: "ffmpegCommandCustomArguments", inputsDB: { outputArguments } }] };
  alignNvencFrameCadence(flow);
  assert.equal(flow.flowPlugins[0].inputsDB.outputArguments, outputArguments);
  assert.equal(hasAlignedNvencFrameCadence(flow), true);
});

test("a replacement that fails reports the approved run as failed instead of leaving it open", () => {
  const { reportFailedReplacement, hasFailedReplacementReport } = require("./install-preservation-flow");
  const flow = { name: "test flow", flowEdges: [
    { id: "a", source: "xG56Of7cp", sourceHandle: "1", target: "reportMediaFidelityCompletion" },
    { id: "b", source: "xG56Of7cp", sourceHandle: "err1", target: "elsewhere" },
    { id: "c", source: "encode", sourceHandle: "err1", target: "fallback" },
  ] };
  assert.equal(hasFailedReplacementReport(flow), false);
  reportFailedReplacement(flow);
  reportFailedReplacement(flow);
  assert.equal(hasFailedReplacementReport(flow), true);
  assert.deepEqual(flow.flowEdges.filter((edge) => edge.sourceHandle === "err1").map((edge) => [edge.source, edge.target]),
    [["encode", "fallback"], ["xG56Of7cp", "reportMediaFidelityFailure"]]);
  assert.equal(flow.flowEdges.filter((edge) => edge.source === "xG56Of7cp" && edge.sourceHandle === "1").length, 1);
});

test("an identical (black) sample never lifts the mean of the samples that show a difference", () => {
  // XPSNR of identical frames is infinite and is stored as 100: one black sample used to turn 40.5 into 52.4.
  assert.equal(qualityReporter.meanMeasuredScore("xpsnr", [40, 41, 100, 40, 41]), 40.5);
  assert.equal(qualityReporter.meanMeasuredScore("xpsnr", [100, 100, 100]), 100);
  // VMAF has no infinite score: 100 is an ordinary measurement there.
  assert.equal(qualityReporter.meanMeasuredScore("vmaf", [94, 100]), 97);
});

test("video that stops before the end of its source is not accepted, whatever the container duration says", async () => {
  const ends = (source, output) => async (input, from) => {
    const last = input === "source" ? source : output;
    return last !== null && last >= from ? last : null;
  };
  const files = { source: { path: "source", index: 0, start: 0 }, output: { path: "output", index: 1, start: 0.021 }, duration: 2700 };
  assert.deepEqual(await qualityReporter.compareVideoEnds({ ...files, readLast: ends(2699.9, 2699.96) }), { passed: true, sourceEnd: 2699.9, outputEnd: 2699.939 });
  // The samples end at about 91%; the last 8% of the picture is missing while audio keeps the duration intact.
  assert.equal((await qualityReporter.compareVideoEnds({ ...files, readLast: ends(2699.9, 2480) })).passed, false);
  assert.equal((await qualityReporter.compareVideoEnds({ ...files, readLast: ends(2699.9, 2697.5) })).passed, false);
  assert.equal((await qualityReporter.compareVideoEnds({ ...files, readLast: ends(2699.9, 2698.2) })).passed, true);
  // A source whose own picture ends early (long audio tail) is compared at that point.
  const from = [];
  const early = ends(2200, 2200.02);
  assert.equal((await qualityReporter.compareVideoEnds({ ...files, readLast: async (input, start) => { from.push([input, start]); return early(input, start); } })).passed, true);
  assert.deepEqual(from, [["source", 2670], ["source", 2100], ["output", 2100]]);
  await assert.rejects(qualityReporter.compareVideoEnds({ ...files, readLast: async () => null }), /video end.*source preserved/i);
});

test("the last video timestamp is the highest one, also with reordered frames and missing pts", () => {
  assert.equal(qualityReporter.highestTimestamp("10.0,9.9\n10.2,10.0\n10.1,10.1\n"), 10.2);
  assert.equal(qualityReporter.highestTimestamp("N/A,9.9\nN/A,10.0\n"), 10);
  assert.equal(qualityReporter.highestTimestamp("\n"), null);
});

test("the output window shift moves only the distorted stream by exactly one frame", () => {
  const base = qualityReporter.comparisonArguments("source", "output", "vmaf", 775.5776, 8, 0, 0, "yuv420p10le", timing);
  const shifted = qualityReporter.comparisonArguments("source", "output", "vmaf", 775.5776, 8, 0, 0, "yuv420p10le", timing, 1);
  const filter = (args) => args[args.indexOf("-filter_complex") + 1];
  assert.match(filter(base), /trim=start_pts=18596:end_pts=18787,setpts=PTS-18596,showinfo@dist/);
  assert.match(filter(shifted), /trim=start_pts=18597:end_pts=18788,setpts=PTS-18597,showinfo@dist/);
  assert.match(filter(shifted), /trim=start_pts=18596:end_pts=18787,setpts=PTS-18596,showinfo@ref/);
  assert.throws(() => qualityReporter.comparisonArguments("source", "output", "vmaf", 0, 8, 0, 0, "yuv420p", timing, 2), /frame shift/);
});

test("missing, duplicated, shifted and irregular decoded frames cannot pass quality verification", () => {
  assert.doesNotThrow(() => qualityReporter.validateComparisonFrames({ ref: [0, 1, 2], dist: [0, 1, 2] }, 3));
  for (const dist of [[0, 1], [0, 0, 2], [1, 2, 3], [0, 1, 3]]) {
    assert.throws(() => qualityReporter.validateComparisonFrames({ ref: [0, 1, 2], dist }, 3), /Unreliable/);
  }
});
test("balanced targets agree across adaptive search and final verification without bypassing stream checks", () => {
  const { alignBalancedQuality } = require("./install-preservation-flow");
  const original = 'const MIN_VMAF = 97;\nconst MIN_XPSNR = 42; module.exports = {vmaf: MIN_VMAF, xpsnr: MIN_XPSNR};';
  const updated = alignBalancedQuality(original, 'test');
  const plugin = {exports: {}};
  new Function('module', updated)(plugin);
  for (const [metric, threshold] of Object.entries(plugin.exports)) {
    assert.equal(threshold, qualityReporter.qualityThreshold(metric));
    assert.equal(qualityReporter.createQualityVerdict(metric, threshold, threshold, true, '').failureCode, null);
    assert.equal(qualityReporter.createQualityVerdict(metric, threshold - 0.01, threshold, true, '').failureCode, 'quality-threshold-failed');
    assert.equal(qualityReporter.createQualityVerdict(metric, threshold + 1, threshold, false, 'missing audio').failureCode, 'post-encode-validation-failed');
  }
  assert.equal(qualityReporter.createQualityVerdict('xpsnr', 41.61, qualityReporter.qualityThreshold('xpsnr'), true, '').failureCode, null);
  assert.equal(alignBalancedQuality(updated, 'test'), updated);
  assert.throws(() => alignBalancedQuality('unknown code', 'test'), /cannot be safely updated/);
  assert.throws(() => alignBalancedQuality(updated.replace('MIN_XPSNR = 41', 'MIN_XPSNR = 40'), 'test'), /mismatched targets/);
});

test("sample search adds a safety margin without weakening final quality evidence", () => {
  const original = `const MIN_VMAF = 95;
const MIN_XPSNR = 41;
const metric = isHdr ? 'xpsnr' : 'vmaf';
const minScore = isHdr ? MIN_XPSNR : MIN_VMAF;
cliArgs.push(isHdr ? '--min-xpsnr' : '--min-vmaf', String(minScore));
setUserVariable('adaptive_quality_evidence', JSON.stringify({ threshold: minScore }));`;
  const updated = addFinalQualitySafetyMargin(original, "test flow");

  assert.match(updated, /const MIN_VMAF = 95;/);
  assert.match(updated, /const MIN_XPSNR = 41;/);
  assert.match(updated, /const VMAF_SAMPLE_MARGIN = 1;/);
  assert.match(updated, /const XPSNR_SAMPLE_MARGIN = 0\.5;/);
  assert.match(updated, /const sampleTarget = minScore \+ \(isHdr \? XPSNR_SAMPLE_MARGIN : VMAF_SAMPLE_MARGIN\);/);
  assert.match(updated, /--min-vmaf', String\(sampleTarget\)/);
  assert.match(updated, /threshold: minScore/);
  assert.doesNotMatch(updated, /threshold: sampleTarget/);
  assert.equal(addFinalQualitySafetyMargin(updated, "test flow"), updated);
  assert.throws(() => addFinalQualitySafetyMargin("unknown code", "test flow"), /cannot be safely added/);
  assert.throws(
    () => addFinalQualitySafetyMargin(updated.replace("String(sampleTarget)", "String(minScore)"), "test flow"),
    /inconsistent final-quality safety margin/,
  );
});
test("final comparison uses actual output as distorted and fails closed without a score", () => {
  const args = qualityReporter.comparisonArguments("source.mkv", "output.mkv", "vmaf", 10, 8, "v:0", "v:0", "yuv420p", timing);
  assert.equal(args[args.indexOf("-i") + 1], "output.mkv");
  assert.match(args[args.indexOf("-filter_complex") + 1], /\[dist\]\[ref\]libvmaf/);
  assert.equal(qualityReporter.parseFinalScore("vmaf", "VMAF score: 98.5"), 98.5);
  assert.equal(qualityReporter.parseFinalScore("xpsnr", "XPSNR average, 240 frames y: 43.2 u: 44.1 v: 45.0"), 43.2);
  assert.equal(qualityReporter.parseFinalScore("xpsnr", "[Parsed_xpsnr_2] XPSNR  y: inf  u: inf  v: inf  (minimum: inf)"), 100);
  assert.equal(qualityReporter.parseFinalScore("xpsnr", "XPSNR  y: 43.2  u: 44.1  v: 45.0  (minimum: 43.2)"), 43.2);
  assert.throws(() => qualityReporter.parseFinalScore("vmaf", "no frames decoded"), /Missing/);
  const mapped = qualityReporter.comparisonArguments("source.mkv", "output.mkv", "xpsnr", 10, 8, 2, 1, "yuv420p", timing);
  assert.match(mapped[mapped.indexOf("-filter_complex") + 1], /\[0:1\].*\[1:2\]/);
  assert.match(mapped[mapped.indexOf("-filter_complex") + 1], /\[ref\]\[dist\]xpsnr/);
  assert.match(args[args.indexOf("-filter_complex") + 1], /model=version=vmaf_v0.6.1/);
});

test("adaptive comparisons pin the same model and native frame rate as final verification", () => {
  const original = "module.exports = () => { const cliArgs = []; const args = {jobLog:()=>{}};\n    args.jobLog(`Adaptieve AV1-analyse: test`); return cliArgs; };";
  const updated = alignComparisonCalibration(original, "test flow");
  const plugin = { exports: {} };
  new Function("module", updated)(plugin);
  assert.deepEqual(plugin.exports(), ["--vmaf-fps", "0", "--xpsnr-fps", "0", "--vmaf-scale", "none", "--vmaf", "model=version=vmaf_v0.6.1", "--vmaf", "n_threads=2"]);
  assert.equal(alignComparisonCalibration(updated, "test flow"), updated);
  assert.throws(() => alignComparisonCalibration("unrecognized implementation", "test flow"), /cannot be safely aligned/);
  const args = qualityReporter.comparisonArguments("source", "output", "vmaf", 0, 8, 0, 0, "yuv420p10le", timing);
  assert.match(args[args.indexOf("-filter_complex") + 1], /format=yuv420p10le/);
});

test("adaptive analysis has a bounded 90-minute deadline with an explicit failure", async () => {
  const vm = require("node:vm");
  const original = "const AB_AV1 = '/app/configs/vmaf-tools/ab-av1';\nconst TIMEOUT_MS = 30 * 60 * 1000;\nmodule.exports = () => new Promise((resolve, reject) => {\n      const stopTimer = setTimeout(() => { child.kill('SIGTERM'); }, TIMEOUT_MS);\nchild.on('close', (code) => { clearTimeout(stopTimer); reject(new Error(`ab-av1 stopte met code ${code}`)); });\n});";
  const updated = extendAdaptiveAnalysisBudget(original, "test flow");
  assert.match(updated, /ab-av1-mfc-0\.11\.7\.1/);
  let deadline;
  let expire;
  let close;
  const signals = [];
  const context = { module: { exports: {} },
    setTimeout: (callback, milliseconds) => { expire = callback; deadline = milliseconds; return 1; },
    clearTimeout: () => {},
    child: { on: (_event, callback) => { close = callback; }, kill: signal => { signals.push(signal); close(null); } },
  };
  vm.runInNewContext(updated, context);
  const result = context.module.exports();
  assert.equal(deadline, 90 * 60 * 1000);
  expire();
  await assert.rejects(result, /limiet van 90 minuten; bronbestand behouden/);
  assert.deepEqual(signals, ["SIGTERM"]);
  assert.equal(extendAdaptiveAnalysisBudget(updated, "test flow"), updated);
  assert.throws(() => extendAdaptiveAnalysisBudget("unknown code", "test flow"), /cannot be safely updated/);
});

test("completion confirms the same run only after replacement size matches", async () => {
  const vm = require("node:vm");
  const sent = [];
  let size = 900;
  const context = { module: { exports: {} }, URL,
    require: () => ({ promises: { stat: async () => ({ size }) }, readFileSync: name => name.endsWith("url") ? "http://example.test/hook" : "synthetic-secret" }),
    postJsonWithRetry: async (_url, _secret, body) => sent.push(JSON.parse(body)),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "report-completed.js"), "utf8"), context);
  const args = () => ({ inputFileObj: { _id: "/library/movie.mkv" }, variables: { user: { media_fidelity_pending_result: JSON.stringify({ state: "processing", externalRunId: "run-1", outputSizeBytes: 900 }) } }, jobLog: () => {} });
  assert.equal((await context.module.exports(args())).outputNumber, 1);
  assert.equal(sent[0].externalRunId, "run-1");
  assert.equal(sent[0].state, "completed");
  size = 1000;
  assert.equal((await context.module.exports(args())).outputNumber, 4);
  assert.equal(sent.length, 1);
});
const markOutputSizePreservation = require("./mark-output-size-preservation");

test("marks an actual output-size rejection as preservation before restoring the original", async () => {
  const logs = [];
  const result = await markOutputSizePreservation({
    inputFileObj: { _id: "/cache/movie-av1.mkv" },
    variables: { user: { adaptive_vmaf_status: "success" } },
    jobLog: (message) => logs.push(message),
  });
  assert.equal(result.outputNumber, 1);
  assert.equal(result.variables.user.media_fidelity_preservation_reason, "actual-output-size-limit");
  assert.match(result.variables.user.media_fidelity_preservation_marker, /2026\.12/);
  assert.match(logs[0], /origineel.*behouden/i);
});

const legacyAdaptiveCode = `module.exports = (input) => {
    const { hasDolbyVision, hasHdr10Plus, isPq, isHlg, primaries, metadataText } = input;
    const variables = {};
    const setUserVariable = (name, value) => { variables[name] = String(value); };
    const args = { jobLog: () => {} };
    const finish = (outputNumber) => ({ outputNumber, variables });
    const hdrType = hasDolbyVision
      ? 'dolby_vision'
      : (hasHdr10Plus ? 'hdr10_plus' : (isPq ? 'hdr10' : (isHlg ? 'hlg' : 'sdr')));
    setUserVariable('adaptive_hdr_type', hdrType);
    if (hasDolbyVision || hasHdr10Plus) {
      setUserVariable('adaptive_vmaf_status', 'protected_dynamic_hdr');
      setUserVariable('adaptive_quality_metric', 'none');
      setUserVariable('adaptive_video_args', '');
      args.jobLog(\`\${hasDolbyVision ? 'Dolby Vision' : 'HDR10+'} gedetecteerd. Dynamische HDR-metadata kan in deze AV1/NVENC-route niet verliesvrij worden gegarandeerd; het origineel blijft daarom behouden.\`);
      return finish(2);
    }
    return { hdrType, variables };
};`;

function loadAdaptive(code) {
  const plugin = { exports: {} };
  new Function("module", code)(plugin);
  return plugin.exports;
}

test("Blu-ray profile 7 compatibility 6 with a present PQ BT.2020 base reaches quality analysis", () => {
  const { enableBluRayHdr10Base } = require('./install-preservation-flow');
  const previous = enableHdr10Fallback(legacyAdaptiveCode, 'test');
  const updated = enableBluRayHdr10Base(previous, 'test');
  const run = loadAdaptive(updated);
  const dv = { dv_profile: 7, dv_bl_signal_compatibility_id: 6, bl_present_flag: 1, el_present_flag: 1 };
  const input = { hasDolbyVision: true, hasHdr10Plus: false, isPq: true, isHlg: false, primaries: 'bt2020', metadataText: JSON.stringify({side_data_list:[dv]}) };
  assert.equal(loadAdaptive(previous)(input).outputNumber, 2);
  assert.equal(run(input).hdrType, 'hdr10');
  for (const changes of [{dv_profile:5},{dv_profile:8},{bl_present_flag:0},{dv_bl_signal_compatibility_id:0}]) {
    assert.equal(run({...input, metadataText:JSON.stringify({...dv,...changes})}).outputNumber, 2);
  }
  for (const changes of [{isPq:false},{primaries:'bt709'},{metadataText:'{"dv_profile":7}{"dv_bl_signal_compatibility_id":6,"bl_present_flag":1}'},{metadataText:'invalid'}]) {
    assert.equal(run({...input,...changes}).outputNumber, 2);
  }
  assert.equal(enableBluRayHdr10Base(updated,'test'),updated);
  assert.throws(()=>enableBluRayHdr10Base('unknown','test'),/cannot be safely upgraded/);
});

test("upgrades HDR10-compatible Dolby Vision and HDR10+ to the XPSNR-gated HDR10 path", () => {
  const upgraded = enableHdr10Fallback(legacyAdaptiveCode, "test flow");
  const run = loadAdaptive(upgraded);

  assert.match(upgraded, /media-fidelity-hdr10-fallback-2026\.10/);
  assert.deepEqual(run({
    hasDolbyVision: true,
    hasHdr10Plus: false,
    isPq: true,
    isHlg: false,
    primaries: "bt2020",
    metadataText: '{"dv_bl_signal_compatibility_id":1}',
  }), {
    hdrType: "hdr10",
    variables: {
      adaptive_source_hdr_type: "dolby_vision",
      adaptive_hdr_type: "hdr10",
      adaptive_hdr_fallback: "dynamic-to-hdr10",
      adaptive_policy_version: "adaptive-av1-hdr10-fallback-v2",
    },
  });
  assert.equal(run({
    hasDolbyVision: false,
    hasHdr10Plus: true,
    isPq: true,
    isHlg: false,
    primaries: "bt2020",
    metadataText: "hdr10+",
  }).variables.adaptive_hdr_fallback, "dynamic-to-hdr10");
  assert.equal(enableHdr10Fallback(upgraded, "test flow"), upgraded);
});

test("HDR10-only playback strips DV only from verified base layers and checks the output", () => {
  const { enableBluRayHdr10Base, enforceHdr10Playback, validateHdr10Playback } = require('./install-preservation-flow');
  const original = legacyAdaptiveCode.replace('return { hdrType, variables };', "const outputArgs = [];\n    setUserVariable('adaptive_video_args', outputArgs.join(' '));\n    return { hdrType, variables };");
  const updated = enforceHdr10Playback(enableBluRayHdr10Base(enableHdr10Fallback(original, 'test'), 'test'), 'test');
  const run = loadAdaptive(updated);
  const args = {hasDolbyVision:true,hasHdr10Plus:false,isPq:true,isHlg:false,primaries:'bt2020'};
  for (const [profile, compatibility] of [[7,6],[8,1]]) {
    const result = run({...args,metadataText:JSON.stringify({dv_profile:profile,dv_bl_signal_compatibility_id:compatibility,bl_present_flag:1,el_present_flag:profile===7?1:0})});
    assert.equal(result.hdrType,'hdr10');
    assert.equal(result.variables.adaptive_video_args,'-bsf:v dovi_rpu=strip=1');
  }
  for (const [profile,compatibility] of [[5,0],[5,1],[8,6]]) {
    assert.equal(run({...args,metadataText:JSON.stringify({dv_profile:profile,dv_bl_signal_compatibility_id:compatibility,bl_present_flag:1,el_present_flag:0})}).outputNumber,2);
  }
  const validRecord = {dv_profile:8,dv_bl_signal_compatibility_id:1,bl_present_flag:1,el_present_flag:0};
  const invalidRecord = {dv_profile:5,dv_bl_signal_compatibility_id:0,bl_present_flag:1,el_present_flag:0};
  assert.equal(run({...args,hasHdr10Plus:true,metadataText:JSON.stringify(invalidRecord)}).outputNumber,2);
  assert.equal(run({...args,metadataText:JSON.stringify([validRecord,invalidRecord])}).outputNumber,2);
  assert.equal(enforceHdr10Playback(updated,'test'),updated);
  const validator = validateHdr10Playback("module.exports=(video,frameProbe,user)=>{\n      const frameText = JSON.stringify(frameProbe).toLowerCase();\n return true;};",'test');
  const check = loadAdaptive(validator);
  const user = {adaptive_dolby_vision_removed:'true'};
  assert.equal(check({side_data_list:[{side_data_type:'Mastering display metadata'}]}, {}, user),true);
  assert.throws(()=>check({side_data_list:[{side_data_type:'DOVI configuration record'}]}, {}, user),/resteert/);
  assert.throws(()=>check({}, {frames:[{side_data_list:[{side_data_type:'Dolby Vision RPU Data'}]}]}, user),/resteert/);
  assert.equal(validateHdr10Playback(validator,'test'),validator);
});

test("keeps Dolby Vision protected when no explicit HDR10-compatible base layer exists", () => {
  const run = loadAdaptive(enableHdr10Fallback(legacyAdaptiveCode, "test flow"));
  const result = run({
    hasDolbyVision: true,
    hasHdr10Plus: false,
    isPq: true,
    isHlg: false,
    primaries: "bt2020",
    metadataText: '{"dv_bl_signal_compatibility_id":0}',
  });

  assert.equal(result.outputNumber, 2);
  assert.equal(result.variables.adaptive_vmaf_status, "protected_dynamic_hdr");
  assert.equal(result.variables.adaptive_hdr_fallback, "none");
  assert.equal(result.variables.adaptive_policy_version, "adaptive-av1-hdr10-protection-v2");
});

test("upgrades the previously installed HDR10 fallback to the general protection policy", () => {
  const previous = enableHdr10Fallback(legacyAdaptiveCode, "test flow")
    .replace("media-fidelity-hdr10-fallback-2026.10", "media-fidelity-hdr10-fallback-2026.09")
    .replace(
      `setUserVariable('adaptive_policy_version', dynamicHdrToHdr10
      ? 'adaptive-av1-hdr10-fallback-v2'
      : ((hasDolbyVision || hasHdr10Plus) ? 'adaptive-av1-hdr10-protection-v2' : 'adaptive-av1-v2'));`,
      "setUserVariable('adaptive_policy_version', dynamicHdrToHdr10 ? 'adaptive-av1-hdr10-fallback-v2' : 'adaptive-av1-v2');",
    );

  const upgraded = enableHdr10Fallback(previous, "test flow");
  const run = loadAdaptive(upgraded);
  const result = run({
    hasDolbyVision: true,
    hasHdr10Plus: false,
    isPq: true,
    isHlg: false,
    primaries: "bt2020",
    metadataText: '{"dv_bl_signal_compatibility_id":0}',
  });

  assert.match(upgraded, /media-fidelity-hdr10-fallback-2026\.10/);
  assert.equal(result.variables.adaptive_policy_version, "adaptive-av1-hdr10-protection-v2");
  assert.equal(enableHdr10Fallback(upgraded, "test flow"), upgraded);
});

test("quality reports identify the deliberate dynamic-HDR to HDR10 policy", () => {
  assert.equal(qualityReporter.describeHdrPolicy({
    adaptive_hdr_fallback: "dynamic-to-hdr10",
    adaptive_source_hdr_type: "dolby_vision",
  }), "Dolby Vision->HDR10");
  assert.equal(qualityReporter.describeHdrPolicy({ adaptive_hdr_fallback: "none" }), null);
});

test("requires content-light metadata only for meaningful non-zero source values", () => {
  const source = `const metadataText = input;
    const hasContentLight = /content light level metadata/.test(metadataText);`;
  const upgradedSource = requireOnlyMeaningfulContentLight(source, "adaptive test");
  const evaluate = new Function("input", `${upgradedSource}\nreturn hasContentLight;`);
  assert.equal(evaluate('{"side_data_type":"Content light level metadata","max_content":0,"max_average":0}'), false);
  assert.equal(evaluate('{"side_data_type":"Content light level metadata","max_content":1000,"max_average":400}'), true);

  const validator = `const frameText = JSON.stringify(frameProbe).toLowerCase();
      if (String(user.adaptive_source_content_light) === 'true' && !/content light level metadata/.test(frameText)) throw new Error('MaxCLL/MaxFALL-metadata ontbreekt in de AV1-uitvoer');`;
  const upgradedValidator = requireOnlyMeaningfulContentLight(validator, "validator test");
  const validate = new Function("frameProbe", "user", upgradedValidator);
  assert.doesNotThrow(() => validate({ max_content: 0, max_average: 0 }, { adaptive_source_content_light: "false" }));
  assert.throws(() => validate({}, { adaptive_source_content_light: "true" }), /Betekenisvolle MaxCLL/);
  assert.doesNotThrow(() => validate({ max_content: 1000, max_average: 400 }, { adaptive_source_content_light: "true" }));
  assert.equal(requireOnlyMeaningfulContentLight(upgradedValidator, "validator test"), upgradedValidator);
});

test("normalizes only contradictory YUV plus GBR SDR metadata for NVENC samples and output", () => {
  const adaptive = `module.exports = () => {
    const pixFmt = 'yuv420p';
    const colorSpace = 'gbr';
    const isPq = false;
    const isHlg = false;
    const isHdr = isPq || isHlg;
    const outputArgs = [];
    const args = { jobLog: () => {} };
    const safeColorValue = () => 'tv';
    const colorRange = '';
    if (isHdr) {
      const safeRange = safeColorValue(colorRange, ['tv', 'pc'], 'tv');
    }
    const cliArgs = [];
    if (isHdr) cliArgs.push('--xpsnr-pix-format', 'yuv420p10le');
    return { normalizeSdrToBt709, outputArgs, cliArgs };
  };`;
  const upgraded = normalizeContradictorySdrColor(adaptive, "adaptive test");
  const plugin = { exports: {} };
  new Function("module", upgraded)(plugin);
  const result = plugin.exports();

  assert.equal(result.normalizeSdrToBt709, true);
  assert.deepEqual(result.outputArgs, [
    "-color_range tv", "-color_primaries bt709", "-color_trc bt709", "-colorspace bt709",
  ]);
  assert.deepEqual(result.cliArgs, [
    "--enc", "color_range=tv", "--enc", "color_primaries=bt709",
    "--enc", "color_trc=bt709", "--enc", "colorspace=bt709",
  ]);
  assert.equal(normalizeContradictorySdrColor(upgraded, "adaptive test"), upgraded);
});

test("declares readiness only when replacement, preservation and both failure exits are exclusive", () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
  const flow = {
    flowPlugins: [
      { id: "nvenc", pluginName: "ffmpegCommandCustomArguments", inputsDB: { outputArguments: "-cq {{{args.variables.user.qual}}} -fps_mode:v passthrough -xerror {{{args.variables.user.media_fidelity_empty_output_guard}}}" } },
      { id: "reportMediaFidelityQuality", fpEnabled: true, inputsDB: { code: read("report-quality.js") } },
      { id: "reportMediaFidelityCompletion", fpEnabled: true, inputsDB: { code: read("report-quality.js") + "\n" + read("report-completed.js") } },
      { id: "reportMediaFidelityPreservation", fpEnabled: true, inputsDB: { code: read("report-preserved.js") } },
      { id: "reportMediaFidelityFailure", fpEnabled: true, inputsDB: { code: read("report-failure.js") } },
      { id: "markMediaFidelitySizePreservation", fpEnabled: true, inputsDB: { code: read("mark-output-size-preservation.js") } },
      { id: "adaptiveVmafCq97", inputsDB: { code: "adaptive_quality_evidence adaptive_success_evidence media-fidelity-positive-savings-search-2026.21 media-fidelity-bluray-hdr10-base-2026.19 media-fidelity-hdr10-playback-2026.20 media-fidelity-quality-search-2026.22 media-fidelity-adaptive-evidence-2026.09 media-fidelity-hdr10-fallback-2026.10 media-fidelity-meaningful-content-light-2026.12 media-fidelity-sdr-yuv-gbr-normalization-2026.12 media-fidelity-comparison-calibration-2026.14 media-fidelity-analysis-budget-2026.15 media-fidelity-balanced-quality-2026.16 media-fidelity-final-quality-margin-2026.24 // media-fidelity-encoder-pass-2026.33 encoderPass: ENCODER_PASS" + "\n" + read("attachment-guard-hook.js") + "\n" + read("adaptive-retry-hook.js") } },
      { id: "validateAv1HdrMetadata", inputsDB: { code: "media-fidelity-meaningful-content-light-2026.12 media-fidelity-hdr10-playback-2026.20" } },
    ],
    flowEdges: [
      { source: "finalCheck", target: "reportMediaFidelityQuality" },
      { source: "reportMediaFidelityQuality", sourceHandle: "1", target: "xG56Of7cp" },
      { source: "xG56Of7cp", sourceHandle: "1", target: "reportMediaFidelityCompletion" },
      { source: "reportMediaFidelityCompletion", sourceHandle: "4", target: "reportMediaFidelityFailure" },
      { source: "reportMediaFidelityQuality", sourceHandle: "4", target: "reportMediaFidelityFailure" },
      { source: "reportMediaFidelityQuality", sourceHandle: "2", target: "nlAVmhQV3" },
      { source: "adaptiveVmafCq97", sourceHandle: "2", target: "reportMediaFidelityPreservation" },
      { source: "reportMediaFidelityPreservation", sourceHandle: "1", target: "nlAVmhQV3" },
      { source: "reportMediaFidelityPreservation", sourceHandle: "4", target: "reportMediaFidelityFailure" },
      { source: "abUXrdfpu", sourceHandle: "2", target: "markMediaFidelitySizePreservation" },
      { source: "abUXrdfpu", sourceHandle: "3", target: "markMediaFidelitySizePreservation" },
      { source: "markMediaFidelitySizePreservation", sourceHandle: "1", target: "reportMediaFidelityPreservation" },
      { source: "reportMediaFidelityFailure", sourceHandle: "1", target: "zf2We8yim" },
      { source: "reportMediaFidelityFailure", sourceHandle: "4", target: "zf2We8yim" },
      { source: "adaptiveVmafCq97", sourceHandle: "1", target: "workerRouting" },
      { source: "nvenc", sourceHandle: "1", target: "container" },
    ],
  };
  const withoutPassBranch = structuredClone(flow);
  require("./install-preservation-flow").addEncoderPassBranch(flow);
  assert.equal(isReady(withoutPassBranch), false);
  assert.equal(isReady(flow), true);
  const unsafeEncode = structuredClone(flow);
  unsafeEncode.flowPlugins[0].inputsDB.outputArguments = unsafeEncode.flowPlugins[0].inputsDB.outputArguments.replace(" {{{args.variables.user.media_fidelity_empty_output_guard}}}", "");
  assert.equal(isReady(unsafeEncode), false);
  // The variable is only safe together with the guard that always sets it.
  const unguarded = structuredClone(flow);
  const adaptiveNode = unguarded.flowPlugins.find(plugin => plugin.id === "adaptiveVmafCq97");
  adaptiveNode.inputsDB.code = adaptiveNode.inputsDB.code.replace(read("attachment-guard-hook.js"), "");
  assert.equal(isReady(unguarded), false);
  const oldMargin = structuredClone(flow);
  oldMargin.flowPlugins.find(plugin => plugin.id === "adaptiveVmafCq97").inputsDB.code = oldMargin.flowPlugins.find(plugin => plugin.id === "adaptiveVmafCq97").inputsDB.code.replace("media-fidelity-final-quality-margin-2026.24", "");
  assert.equal(isReady(oldMargin), false);
  const oldBudget = structuredClone(flow);
  oldBudget.flowPlugins.find(plugin => plugin.id === "adaptiveVmafCq97").inputsDB.code = oldBudget.flowPlugins.find(plugin => plugin.id === "adaptiveVmafCq97").inputsDB.code.replace("media-fidelity-analysis-budget-2026.15", "");
  assert.equal(isReady(oldBudget), false);
  assert.equal(isReady({ ...flow, flowEdges: [...flow.flowEdges, { source: "_72TLHxLc", sourceHandle: "1", target: "nlAVmhQV3" }] }), true);
  assert.equal(isReady({ ...flow, flowEdges: [...flow.flowEdges, { source: "legacy", sourceHandle: "1", target: "xG56Of7cp" }] }), false);
  assert.equal(isReady({ ...flow, flowEdges: [...flow.flowEdges, { source: "legacy", sourceHandle: "1", target: "nlAVmhQV3" }] }), false);
  assert.equal(isReady({ ...flow, flowEdges: flow.flowEdges.map((edge) => edge.source === "reportMediaFidelityFailure" && edge.sourceHandle === "4" ? { ...edge, target: "nlAVmhQV3" } : edge) }), false);
  assert.equal(isReady({ ...flow, flowEdges: flow.flowEdges.map((edge) => edge.source === "abUXrdfpu" && edge.sourceHandle === "2" ? { ...edge, target: "wFa2GjtyQ" } : edge) }), false);

  // A Sonarr/Radarr notify step needs its error edge into the success fallback.
  const notifying = structuredClone(flow);
  notifying.flowPlugins.push({ id: "7cEM9Ueje", pluginName: "notifyRadarrOrSonarr", inputsDB: {} });
  assert.equal(isReady(notifying), false);
  notifying.flowPlugins.push({ id: "mediaFidelityLibraryNotifyFallback", fpEnabled: true, inputsDB: { code: read("library-notify-fallback.js") } });
  notifying.flowEdges.push({ source: "7cEM9Ueje", sourceHandle: "err1", target: "mediaFidelityLibraryNotifyFallback" });
  assert.equal(isReady(notifying), true);
  assert.equal(isReady({ ...notifying, flowEdges: [...notifying.flowEdges, { source: "mediaFidelityLibraryNotifyFallback", sourceHandle: "1", target: "zf2We8yim" }] }), false);
  assert.equal(isReady({ ...notifying, flowEdges: notifying.flowEdges.map((edge) => edge.sourceHandle === "err1" ? { ...edge, target: "reportMediaFidelityFailure" } : edge) }), false);
});

test("drops the empty-stream stop only for sources with attachment streams", async () => {
  const { installAttachmentGuard } = require("./install-preservation-flow");
  const base = "module.exports = async (args) => ({ outputNumber: 1, outputFileObj: args.inputFileObj, variables: args.variables });";
  const code = installAttachmentGuard(base, "test flow");
  assert.equal(installAttachmentGuard(code, "test flow"), code);
  assert.throws(() => installAttachmentGuard(code.replace("codec_type === 'attachment'", "codec_type === 'data'"), "test flow"), /does not match/);
  const run = async (streams) => {
    const module = { exports: {} };
    new Function("module", "require", code)(module, require);
    const args = { inputFileObj: { _id: "/mnt/media/a.mkv", ...(streams ? { ffProbeData: { streams } } : {}) }, variables: { user: {} }, jobLog: () => {} };
    const result = await module.exports(args);
    assert.equal(result.outputNumber, 1);
    return args.variables.user.media_fidelity_empty_output_guard;
  };
  assert.equal(await run([{ codec_type: "video" }, { codec_type: "audio" }, { codec_type: "subtitle" }]), "-abort_on empty_output_stream");
  assert.equal(await run([{ codec_type: "video" }, { codec_type: "subtitle" }, { codec_type: "attachment" }]), "");
  assert.equal(await run(null), "-abort_on empty_output_stream");
});

test("ends a notify failure after a confirmed replacement as a logged success", async () => {
  const fallback = require("./library-notify-fallback.js");
  const lines = [];
  const input = { _id: "/mnt/media/Series/Show/Show - S01E01.mkv" };
  const result = await fallback({ inputFileObj: input, variables: { user: {} }, jobLog: (line) => lines.push(line) });
  assert.equal(result.outputNumber, 1);
  assert.equal(result.outputFileObj, input);
  assert.match(lines[0], /vervanging is al bevestigd/);
});

test("routes only measured quality misses with valid streams to source preservation", () => {
  assert.equal(qualityReporter.rejectionOutput({ failureCode: "quality-threshold-failed" }, true), 2);
  assert.equal(qualityReporter.rejectionOutput({ failureCode: "quality-threshold-failed" }, false), 4);
  assert.equal(qualityReporter.rejectionOutput({ failureCode: "post-encode-validation-failed" }, true), 4);
});

test("refuses live Flow writes while any Tdarr worker is active", async () => {
  const response = (value) => ({ ok: true, text: async () => JSON.stringify(value) });
  await assert.doesNotReject(() => assertNoActiveWorkers("http://tdarr", async () => response({ node: { nodePaused: true, workers: {} } })));
  await assert.rejects(() => assertNoActiveWorkers("http://tdarr", async () => response({ node: { workers: {} } })), /paused/);
  for (const malformed of [null, [], {}, { error: "offline" }]) {
    await assert.rejects(() => assertNoActiveWorkers("http://tdarr", async () => response(malformed)), /structure/);
  }
  await assert.rejects(
    () => assertNoActiveWorkers("http://tdarr", async () => response({ node: { workers: { worker1: { status: "Execute" } } } })),
    /1 Tdarr worker\(s\) are active/,
  );
});
const { EventEmitter } = require('node:events');
const vm = require('node:vm');
function retryHarness(plans, options = {}) {
  const fs = require('node:fs');
  const code = fs.readFileSync(require('node:path').join(__dirname, 'adaptive-retry-hook.js'), 'utf8');
  let analysisCalls = 0;
  let requests = 0;
  const args = { variables: { user: {} }, originalLibraryFile: { _id: '/source.mkv' }, inputFileObj: { _id: '/source.mkv' }, jobLog: () => {} };
  const stat = { size: 1000, mtimeMs: 1234, ino: 12 };
  const fakeFs = { promises: { stat: async () => ({ ...stat, ...(options.sourceChanged && analysisCalls ? { size: 2000 } : {}) }) },
    readFileSync: path => path.endsWith('secret') ? 'test-secret' : 'http://localhost/api/webhooks/tdarr-quality' };
  const transport = { request: (url, config, callback) => {
    const req = new EventEmitter();
    req.destroy = error => req.emit('error', error);
    req.end = body => {
      assert.equal(JSON.parse(body).reanalysisPolicy, 'quality-search-2026.22');
      const nonce = config.headers['x-media-codec-webhook-nonce'];
      const timestamp = config.headers['x-media-codec-webhook-timestamp'];
      const expected = require('node:crypto').createHmac('sha256', 'test-secret').update(`${timestamp}\n${nonce}\nPOST\n/api/webhooks/tdarr-quality/retry-plan\n`).update(body).digest('hex');
      assert.equal(config.headers['x-media-codec-webhook-signature'], 'sha256=' + expected);
      const plan = plans[Math.min(requests++, plans.length - 1)];
      queueMicrotask(() => { const res = new EventEmitter(); res.statusCode = plan.status || 200; callback(res);
        if (options.timeoutAfterHeaders) req.emit('timeout');
        res.emit('data', JSON.stringify(plan.body || plan)); res.emit('end'); });
    };
    return req;
  } };
  const module = { exports: async () => { analysisCalls++; args.variables.user.qual = options.freshCq || '42'; return { outputNumber: options.outputNumber || 1, variables: args.variables, outputFileObj: args.inputFileObj }; } };
  vm.runInNewContext(code, { module, require: name => name === 'fs' ? fakeFs : name === 'http' ? transport : require(name), URL, Buffer, Date, setTimeout, clearTimeout });
  return { run: () => module.exports(args), args, calls: () => analysisCalls, requests: () => requests };
}
test('adaptive retry hook signs its plan request and applies lower CQ only after source analysis', async () => {
  const h = retryHarness([{ attempt: 2, parentRunId: 'run1', cq: 40 }]);
  assert.equal((await h.run()).outputNumber, 1); assert.equal(h.calls(), 1); assert.equal(h.requests(), 2);
  assert.equal(h.args.variables.user.qual, '40'); assert.equal(JSON.parse(h.args.variables.user.media_fidelity_quality_retry).attempt, 2);
});
test('retry hook accepts a valid response body that completes immediately after the request timeout event', async () => {
  const h = retryHarness([{ attempt: 2, parentRunId: 'run1', cq: 40 }], { timeoutAfterHeaders: true });
  assert.equal((await h.run()).outputNumber, 1);
  assert.equal(h.requests(), 2);
});
test('retry hook stops on pause, invalid plans and source changes without allowing an encode', async () => {
  for (const [plans, options] of [
    [[{ status: 409 }], {}], [[{ attempt: 7, parentRunId: 'run1', cq: 40 }], {}],
    [[{ attempt: 2, parentRunId: 'run1', cq: 40 }, { status: 409 }], {}],
    [[{ attempt: 2, parentRunId: 'run1', cq: 40 }], { sourceChanged: true }],
  ]) { const h = retryHarness(plans, options); assert.equal((await h.run()).outputNumber, 4); }
});
test('retry hook cannot bypass an adaptive preservation decision', async () => {
  const h = retryHarness([{ attempt: 2, parentRunId: 'run1', cq: 40 }], { outputNumber: 2 });
  assert.equal((await h.run()).outputNumber, 2); assert.equal(h.args.variables.user.qual, '42');
});

test('one HDR reassessment uses fresh analysis CQ and rechecks admission before encoding', async () => {
  const plan = { attempt: 2, parentRunId: 'old-hdr', cq: null, reanalysis: true };
  const h = retryHarness([plan]);
  assert.equal((await h.run()).outputNumber, 1);
  assert.equal(h.args.variables.user.qual, '42');
  assert.equal(h.requests(), 2);
  const paused = retryHarness([plan, {status:409}]);
  assert.equal((await paused.run()).outputNumber, 4);
  const protectedAgain = retryHarness([plan], {outputNumber:2});
  assert.equal((await protectedAgain.run()).outputNumber, 2);
});


test("sample search explores positive savings without changing quality or final size gates", () => {
  const { allowPositiveSavingsSearch } = require('./install-preservation-flow');
  const original = 'const MAX_ENCODED_PERCENT = 85;\nconst MIN_VMAF = 95; const MIN_XPSNR = 41;\nif (outputSize >= sourceSize) throw new Error("No savings");';
  const updated = allowPositiveSavingsSearch(original, 'test');
  assert.match(updated, /const MAX_ENCODED_PERCENT = 100;/);
  assert.ok(updated.endsWith(original.split('\n').slice(1).join('\n')));
  assert.equal(allowPositiveSavingsSearch(updated, 'test'), updated);
  assert.throws(() => allowPositiveSavingsSearch(original.replace('85', '110'), 'test'), /unknown sample savings policy/);
  assert.throws(() => allowPositiveSavingsSearch(updated.replace('100', '110'), 'test'), /inconsistent sample savings policy/);
});


test("CQ search expands to 18 idempotently without changing limits or quality targets", () => {
  const { extendQualitySearchFloor } = require('./install-preservation-flow');
  const original = "const CACHE_DIR = '/app/configs/vmaf-tools/cache';\n" + 'const MIN_CQ = 24;\nconst MAX_CQ = 42; const MIN_VMAF = 95; const MIN_XPSNR = 41;';
  const updated = extendQualitySearchFloor(original, 'test');
  assert.match(updated, /const MIN_CQ = 18;/);
  assert.ok(updated.endsWith(original.split('\n').slice(2).join('\n')));
  assert.match(updated, /cache-quality-search-2026\.22/);
  assert.equal(extendQualitySearchFloor(updated, 'test'), updated);
  assert.throws(() => extendQualitySearchFloor(original.replace('24', '12'), 'test'), /unknown CQ search floor/);
  assert.throws(() => extendQualitySearchFloor(updated.replace('18', '12'), 'test'), /inconsistent CQ search floor/);
});


test('signed quality search supports CQ18 and later bounded reassessment attempts', async () => {
  for (const plan of [{ attempt: 2, parentRunId: 'low-score', cq: 18 }, { attempt: 3, parentRunId: 'old-search', cq: null, reanalysis: true }, { attempt: 6, parentRunId: 'old-search', cq: null, reanalysis: true }]) {
    const h = retryHarness([plan], { freshCq: '18' });
    assert.equal((await h.run()).outputNumber, 1);
    assert.equal(h.args.variables.user.qual, '18');
  }
  for (const [plan, freshCq] of [[{attempt:2,parentRunId:'x',cq:17},'18'], [{attempt:2,parentRunId:'x',cq:18},'17'], [{attempt:7,parentRunId:'x',cq:null,reanalysis:true},'18']]) {
    assert.equal((await retryHarness([plan], {freshCq}).run()).outputNumber, 4);
  }
});

test('missing preservation measurements do not fabricate historical search bounds', () => {
  const { createAdaptiveEvidence } = require('./report-preserved');
  assert.deepEqual(createAdaptiveEvidence(null, 'XPSNR'), { provenance:'tdarr-flow',quality:'partial',metric:'xpsnr' });
  const measured = { cqMin:18, maximumSourcePercent:100, threshold:41, observations:[{cq:18,score:40.9,encodedPercent:90}] };
  assert.deepEqual(createAdaptiveEvidence(measured, 'XPSNR'), {provenance:'tdarr-flow',...measured,quality:'exact'});
});


test('preservation ids are stable within an attempt but distinct across reanalysis attempts', () => {
  const { preservationRunId, parseQualityRetry } = require('./report-preserved');
  const stat = {mtimeMs:123,size:1000};
  const attempt2 = parseQualityRetry(JSON.stringify({sourceFingerprint:'a'.repeat(64),attempt:2,parentRunId:'original'}));
  const id2 = preservationRunId('/source.mkv',stat,'quality-size-tradeoff',attempt2);
  assert.equal(id2,preservationRunId('/source.mkv',stat,'quality-size-tradeoff',attempt2));
  const attempt3 = parseQualityRetry(JSON.stringify({...attempt2,attempt:3,parentRunId:id2}));
  assert.notEqual(id2,preservationRunId('/source.mkv',stat,'quality-size-tradeoff',attempt3));
  const legacy = 'tdarr-preserved:' + require('node:crypto').createHash('sha256').update('/source.mkv\n123\n1000\nquality-size-tradeoff').digest('hex');
  assert.equal(preservationRunId('/source.mkv',stat,'quality-size-tradeoff'),legacy);
  assert.throws(()=>parseQualityRetry(JSON.stringify({...attempt2,attempt:7})), /Invalid preservation retry identity/);
});
