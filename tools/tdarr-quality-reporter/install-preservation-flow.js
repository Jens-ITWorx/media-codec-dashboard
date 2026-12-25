const fs = require("node:fs");
const path = require("node:path");

const flowIds = new Set(["bequhz1o2", "NzQmKUeXg"]);
const reporterId = "reportMediaFidelityPreservation";
const qualityReporterId = "reportMediaFidelityQuality";
const failureReporterId = "reportMediaFidelityFailure";
const adaptiveId = "adaptiveVmafCq97";
const validatorId = "validateAv1HdrMetadata";
const compareFileSizeId = "abUXrdfpu";
const sizePreservationMarkerId = "markMediaFidelitySizePreservation";
const completionId = "reportMediaFidelityCompletion";
const keepOriginalId = "nlAVmhQV3";
const failFlowId = "zf2We8yim";
const notifyFallbackId = "mediaFidelityLibraryNotifyFallback";
const notifyPluginName = "notifyRadarrOrSonarr";
const tdarrUrl = process.argv.find((argument) => argument.startsWith("--url="))?.slice(6)?.replace(/\/$/, "");
const apply = process.argv.includes("--apply");

// Flow code is installed with LF line endings, whatever the checkout uses: a CRLF
// checkout (core.autocrlf on Windows) would otherwise rewrite every live node and
// break the exact-text checks of the upgrade chain.
const readSource = (...parts) => fs.readFileSync(path.join(__dirname, ...parts), "utf8").replace(/\r\n/g, "\n");
const reporterCode = readSource("report-preserved.js");
const qualityReporterCode = readSource("report-quality.js");
const completionCode = qualityReporterCode + "\n" + readSource("report-completed.js");
const failureReporterCode = readSource("report-failure.js");
const sizePreservationMarkerCode = readSource("mark-output-size-preservation.js");
const notifyFallbackCode = readSource("library-notify-fallback.js");
const adaptiveEvidenceMarker = "media-fidelity-adaptive-evidence-2026.09";
const previousDynamicHdrPolicyMarker = "media-fidelity-hdr10-fallback-2026.09";
const dynamicHdrPolicyMarker = "media-fidelity-hdr10-fallback-2026.10";
const meaningfulContentLightMarker = "media-fidelity-meaningful-content-light-2026.12";
const sdrColorNormalizationMarker = "media-fidelity-sdr-yuv-gbr-normalization-2026.12";
const comparisonCalibrationMarker = "media-fidelity-comparison-calibration-2026.14";
const analysisBudgetMarker = "media-fidelity-analysis-budget-2026.15";
const balancedQualityMarker = "media-fidelity-balanced-quality-2026.16";
const qualitySearchMarker = "media-fidelity-quality-search-2026.22";
const positiveSavingsMarker = "media-fidelity-positive-savings-search-2026.21";
const finalQualityMarginMarker = "media-fidelity-final-quality-margin-2026.24";
const retryHook = readSource("adaptive-retry-hook.js");
const attachmentGuardHook = readSource("attachment-guard-hook.js");
const attachmentGuardMarker = "media-fidelity-attachment-guard-2026.28";
const encoderPassMarker = "media-fidelity-encoder-pass-2026.33";
// 2026.34 decodes the source on the GPU (NVDEC) during the quality search.
const nvdecSearchMarker = "media-fidelity-nvdec-search-2026.34";
// 2026.40 retries the same search with CPU libvmaf on the specific CUDA allocator assertion.
const { useGpuVmafForQualitySearch, hasGpuVmafQualitySearch } = require("./gpu-vmaf-search");
// 2026.38 no longer re-encodes on the CPU after an NVENC error.
const { disableCpuEncodeFallback, hasNoCpuEncodeFallback } = require("./cpu-fallback");
// 2026.39 drops the empty-stream stop for sources with subtitle tracks.
const { allowEmptySubtitleStreams, hasEmptySubtitleGuard } = require("./empty-subtitle-guard");
// 2026.31 searched SVT-AV1 from CRF 10; grainy Blu-ray remuxes reached only
// VMAF 94-96 there at 32-43% of the source, so 2026.32 searches from CRF 1.
// 2026.33 keeps an SVT-AV1 encode error out of the Flow's CPU fallback.
const previousEncoderPassMarker = "media-fidelity-encoder-pass-2026.31";
const floorEncoderPassMarker = "media-fidelity-encoder-pass-2026.32";
const encoderPassCheckId = "mediaFidelityEncoderPassCheck";
const svtEncoderId = "mediaFidelitySvtEncoder";
const svtArgumentsId = "mediaFidelitySvtArguments";
const svtOutputArguments = "-crf {{{args.variables.user.qual}}} -preset 6 -svtav1-params lp=4 {{{args.variables.user.adaptive_video_args}}} -fps_mode:v passthrough -xerror {{{args.variables.user.media_fidelity_empty_output_guard}}}";
// Set by the attachment guard on every run: the guard flag, or empty for sources with attachments.
const emptyOutputGuardTemplate = "{{{args.variables.user.media_fidelity_empty_output_guard}}}";
const legacyRetryHooks = [
  "adaptive-retry-hook-2026.18.js",
  "adaptive-retry-hook-2026.18-bluray-hdr10.js",
  "adaptive-retry-hook-2026.18-quality-search.js",
].map((filename) => readSource("fixtures", filename));
const supportedRetryHooks = new Map([
  ["2026.18", legacyRetryHooks],
  ["2026.23", [readSource("fixtures", "adaptive-retry-hook-2026.23.js")]],
  ["2026.31", [readSource("fixtures", "adaptive-retry-hook-2026.31.js")]],
  ["2026.32", [retryHook, readSource("fixtures", "adaptive-retry-hook-2026.32-raw-secret.js")]],
]);

function normalizeRetryHook(code) {
  return code.trim().replace(/\r\n/g, "\n");
}

// The attachment guard is the last block of the adaptive code before the retry
// hook. It is appended once and must match this release exactly afterwards.
function installAttachmentGuard(code, flowName) {
  const source = String(code || "").trimEnd();
  const index = source.indexOf(`// ${attachmentGuardMarker}`);
  if (index === -1) {
    if (source.includes("adaptiveBeforeAttachmentGuard")) throw new Error(`${flowName}: attachment guard is malformed`);
    return `${source}\n${attachmentGuardHook.trim()}`;
  }
  if (normalizeRetryHook(source.slice(index)) !== normalizeRetryHook(attachmentGuardHook)) {
    throw new Error(`${flowName}: installed attachment guard does not match this release`);
  }
  return source;
}

// The live flow carries a block of its own after the retry hook since 2026-11-28 (GPU preflight; cover art, unknown
// subtitles and data streams dropped before the encode). An upgrade keeps it as it is.
const localBlockMarker = /\n\/\/ [a-z0-9]+-flow-opt-\d{8}\n/;

function installedLocalBlock(code) {
  const source = String(code || "").replace(/\r\n/g, "\n");
  return source.slice(withoutLocalBlock(source).length).trim();
}

function installAdaptiveRetryHook(installedCode, flowName) {
  const localBlock = installedLocalBlock(installedCode);
  const source = localBlock ? withoutLocalBlock(installedCode) : String(installedCode || "");
  const markerReferences = [...source.matchAll(/media-fidelity-quality-retry-[^\r\n]*/g)];
  const markerLines = [...source.matchAll(/^\/\/ media-fidelity-quality-retry-([^\r\n]+)\r?$/gm)];
  if (markerReferences.length !== markerLines.length || markerLines.some((match) => !/^2026\.\d+$/.test(match[1]))) {
    throw new Error(`${flowName}: unrecognized quality retry marker`);
  }
  if (markerLines.length > 1) throw new Error(`${flowName}: multiple quality retry markers`);
  if (markerLines.length === 1 && !supportedRetryHooks.has(markerLines[0][1])) {
    throw new Error(`${flowName}: unsupported quality retry marker ${markerLines[0][1]}`);
  }

  let baseCode = source.trimEnd();
  if (markerLines.length === 1) {
    const installedHook = source.slice(markerLines[0].index).trim();
    const expectedHooks = supportedRetryHooks.get(markerLines[0][1]);
    if (!expectedHooks.some((expectedHook) => normalizeRetryHook(installedHook) === normalizeRetryHook(expectedHook))) {
      throw new Error(`${flowName}: installed quality retry hook does not match supported ${markerLines[0][1]} wrapper`);
    }
    baseCode = source.slice(0, markerLines[0].index).trimEnd();
  } else if (source.includes("adaptiveBeforeQualityRetry")) {
    throw new Error(`${flowName}: installed quality retry hook is malformed`);
  }
  if (!baseCode) throw new Error(`${flowName}: adaptive node is empty before quality retry hook`);
  baseCode = installAttachmentGuard(baseCode, flowName);
  assertPluginSyntax(baseCode, `${flowName} adaptive node before quality retry hook`);
  const updated = localBlock ? `${baseCode}\n${retryHook.trimEnd()}\n\n${localBlock}\n` : `${baseCode}\n${retryHook}`;
  assertPluginSyntax(updated, `${flowName} adaptive node`);
  return updated;
}

// Both keep the source timestamps and never duplicate a frame; vfr only drops one that shares its timestamp with
// another. A mode that was set in Tdarr stays; without one, passthrough is added.
const alignedFrameModes = new Set(["passthrough", "vfr"]);

function alignNvencFrameCadence(flow) {
  const plugins = flow.flowPlugins.filter(plugin => plugin.pluginName === "ffmpegCommandCustomArguments"
    && /-cq\s+\{/.test(plugin.inputsDB?.outputArguments || ""));
  if (plugins.length !== 1) throw new Error(`${flow.name}: expected one adaptive NVENC argument node`);
  const plugin = plugins[0];
  const output = plugin.inputsDB.outputArguments;
  if (/(?:^|\s)-(?:vsync|r)(?::\S+)?\s/.test(output)) throw new Error(`${flow.name}: conflicting frame cadence option`);
  const modes = [...output.matchAll(/(?:^|\s)-fps_mode(?::\S+)?\s+(\S+)/g)];
  if (modes.length > 1 || modes.some(match => !alignedFrameModes.has(match[1]))) {
    throw new Error(`${flow.name}: conflicting frame synchronization mode`);
  }
  if (modes.length === 0) plugin.inputsDB = { ...plugin.inputsDB, outputArguments: `${output} -fps_mode:v passthrough` };
  return flow;
}

function hasAlignedNvencFrameCadence(flow) {
  const plugins = flow.flowPlugins.filter(plugin => plugin.pluginName === "ffmpegCommandCustomArguments"
    && /-cq\s+\{/.test(plugin.inputsDB?.outputArguments || ""));
  if (plugins.length !== 1) return false;
  const output = plugins[0].inputsDB.outputArguments;
  const modes = [...output.matchAll(/(?:^|\s)-fps_mode(?::\S+)?\s+(\S+)/g)];
  return modes.length === 1 && alignedFrameModes.has(modes[0][1])
    && !/(?:^|\s)-(?:vsync|r)(?::\S+)?\s/.test(output);
}

// FFmpeg can otherwise exit successfully after dropping every video packet
// while muxing audio/subtitles. Stop at the first error and reject empty streams.
// The empty-stream flag comes from the attachment guard variable: present for
// every source except one with attachment streams, which never carry packets.
function alignEncodeFailureHandling(flow) {
  const plugins = flow.flowPlugins.filter(plugin => plugin.pluginName === "ffmpegCommandCustomArguments"
    && /-cq\s+\{/.test(plugin.inputsDB?.outputArguments || ""));
  if (plugins.length !== 1) throw new Error(`${flow.name}: expected one adaptive NVENC argument node`);
  const plugin = plugins[0];
  let output = plugin.inputsDB.outputArguments;
  if (/(?:^|\s)-noxerror(?:\s|$)/.test(output)) throw new Error(`${flow.name}: conflicting encode error handling`);
  const abort = [...output.matchAll(/(?:^|\s)-abort_on\s+(\S+)/g)];
  const templates = output.split(emptyOutputGuardTemplate).length - 1;
  if (abort.length > 1 || templates > 1 || abort.length + templates > 1 || abort.some(match => match[1] !== "empty_output_stream")) {
    throw new Error(`${flow.name}: conflicting empty-stream handling`);
  }
  if (!/(?:^|\s)-xerror(?:\s|$)/.test(output)) output += " -xerror";
  if (abort.length === 1) output = output.replace(/(^|\s)-abort_on\s+empty_output_stream(?=\s|$)/, `$1${emptyOutputGuardTemplate}`);
  else if (templates === 0) output += ` ${emptyOutputGuardTemplate}`;
  plugin.inputsDB = { ...plugin.inputsDB, outputArguments: output };
  return flow;
}

function hasSafeEncodeFailureHandling(flow) {
  try {
    const copy = structuredClone(flow);
    alignEncodeFailureHandling(copy);
    return JSON.stringify(copy) === JSON.stringify(flow);
  } catch { return false; }
}
const previousPolicyAssignment = "setUserVariable('adaptive_policy_version', dynamicHdrToHdr10 ? 'adaptive-av1-hdr10-fallback-v2' : 'adaptive-av1-v2');";
const currentPolicyAssignment = `setUserVariable('adaptive_policy_version', dynamicHdrToHdr10
      ? 'adaptive-av1-hdr10-fallback-v2'
      : ((hasDolbyVision || hasHdr10Plus) ? 'adaptive-av1-hdr10-protection-v2' : 'adaptive-av1-v2'));`;

function normalizeCode(value) {
  return String(value || "").replace(/\r\n/g, "\n");
}

// A dashboard-planned second pass for a deliberately kept SDR source:
// gpu-measure searches the GPU without the size cap and never encodes above
// 100%; svt-av1 searches and encodes with SVT-AV1 preset 6 on four CPU threads.
// Quality targets, sample margins and every later gate stay unchanged.
const encoderPassEdits = [
  ["  const MAX_ENCODED_PERCENT = 100; // media-fidelity-positive-savings-search-2026.21\n",
    `  const MAX_ENCODED_PERCENT = 100; // media-fidelity-positive-savings-search-2026.21
  // ${encoderPassMarker}
  const ENCODER_PASS = ['gpu-measure', 'svt-av1'].includes(String(args.variables.user.media_fidelity_encoder_pass || ''))
    ? String(args.variables.user.media_fidelity_encoder_pass) : '';
  const SVT_PASS = ENCODER_PASS === 'svt-av1';
  const SEARCH_MAX_PERCENT = ENCODER_PASS === 'gpu-measure' ? 1000 : MAX_ENCODED_PERCENT;
  const [PASS_CQ_MIN, PASS_CQ_MAX] = SVT_PASS ? [1, 55] : [MIN_CQ, MAX_CQ];
`],
  ["    if (is10Bit) outputArgs.push('-pix_fmt p010le');",
    "    if (is10Bit) outputArgs.push(SVT_PASS ? '-pix_fmt yuv420p10le' : '-pix_fmt p010le');"],
  [`    const cliArgs = [
      'crf-search', '--input', input, '--encoder', 'av1_nvenc', '--preset', 'p7',
      '--pix-format', searchPixFmt,
      isHdr ? '--min-xpsnr' : '--min-vmaf', String(sampleTarget),
      '--min-crf', String(MIN_CQ), '--max-crf', String(MAX_CQ),
      '--max-encoded-percent', String(MAX_ENCODED_PERCENT),
      '--min-samples', String(MIN_SAMPLES), '--sample-duration', SAMPLE_DURATION,
      '--temp-dir', tempDir,
      '--enc', 'rc=vbr', '--enc', 'tune=hq', '--enc', 'multipass=fullres',
      '--enc', 'rc-lookahead=20', '--enc', 'bf=4', '--enc', 'spatial-aq=1',
      '--enc', 'aq-strength=8', '--enc', 'extra_sei=1', '--stdout-format', 'json',
    ];`,
    `    if (ENCODER_PASS && isHdr) throw new Error('Een tweede pass is alleen bedoeld voor SDR-bronnen; bronbestand behouden.');
    const cliArgs = SVT_PASS ? [
      'crf-search', '--input', input, '--encoder', 'libsvtav1', '--preset', '6',
      '--pix-format', searchPixFmt,
      '--min-vmaf', String(sampleTarget),
      '--min-crf', String(PASS_CQ_MIN), '--max-crf', String(PASS_CQ_MAX), '--crf-increment', '1',
      '--max-encoded-percent', String(SEARCH_MAX_PERCENT),
      '--min-samples', String(MIN_SAMPLES), '--sample-duration', SAMPLE_DURATION,
      '--temp-dir', tempDir, '--svt', 'lp=4', '--stdout-format', 'json',
    ] : [
      'crf-search', '--input', input, '--encoder', 'av1_nvenc', '--preset', 'p7',
      '--pix-format', searchPixFmt,
      isHdr ? '--min-xpsnr' : '--min-vmaf', String(sampleTarget),
      '--min-crf', String(MIN_CQ), '--max-crf', String(MAX_CQ),
      '--max-encoded-percent', String(SEARCH_MAX_PERCENT),
      '--min-samples', String(MIN_SAMPLES), '--sample-duration', SAMPLE_DURATION,
      '--temp-dir', tempDir,
      '--enc', 'rc=vbr', '--enc', 'tune=hq', '--enc', 'multipass=fullres',
      '--enc', 'rc-lookahead=20', '--enc', 'bf=4', '--enc', 'spatial-aq=1',
      '--enc', 'aq-strength=8', '--enc', 'extra_sei=1', '--stdout-format', 'json',
    ];`],
  ["      }, TIMEOUT_MS);", "      }, SVT_PASS ? 3 * TIMEOUT_MS : TIMEOUT_MS);"],
  [`    const tempDir = path.join(args.workDir, 'adaptive-vmaf-cq');`, `    // An SVT-AV1 encode error must end in the failure report, never in the Flow's preset-10 CPU fallback.\n    if (SVT_PASS) setUserVariable('fallbackToCPUEncoding', 'false');\n    const tempDir = path.join(args.workDir, 'adaptive-vmaf-cq');`],
  ["    if (!Number.isFinite(selectedCq) || selectedCq < MIN_CQ || selectedCq > MAX_CQ) throw new Error(`Ongeldige CQ ontvangen van ab-av1: ${selected.crf}`);",
    "    if (!Number.isFinite(selectedCq) || selectedCq < PASS_CQ_MIN || selectedCq > PASS_CQ_MAX) throw new Error(`Ongeldige CQ ontvangen van ab-av1: ${selected.crf}`);"],
  [`    args.jobLog(\`Adaptieve keuze: CQ\${selectedCq}, \${metric.toUpperCase()} \${selectedScore.toFixed(2)}, voorspelde videostroom \${Number(selected.predicted_encode_percent).toFixed(1)}% van de bron.\`);
    return finish(1);`,
    `    args.jobLog(\`Adaptieve keuze: CQ\${selectedCq}, \${metric.toUpperCase()} \${selectedScore.toFixed(2)}, voorspelde videostroom \${Number(selected.predicted_encode_percent).toFixed(1)}% van de bron.\`);
    if (ENCODER_PASS === 'gpu-measure' && !(Number(selected.predicted_encode_percent) <= MAX_ENCODED_PERCENT)) {
      // A measurement only: the size this quality needs is recorded, the original stays.
      setUserVariable('adaptive_vmaf_status', 'unsuitable');
      setUserVariable('adaptive_vmaf_reason', \`GPU-meting: \${Number(selected.predicted_encode_percent).toFixed(1)}% van de bronvideo nodig\`);
      return finish(2);
    }
    return finish(1);`],
]

function installEncoderPass(code, flowName) {
  let updated = normalizeCode(code);
  if (updated.includes(`// ${previousEncoderPassMarker}\n`)) {
    const previousFloor = "  const [PASS_CQ_MIN, PASS_CQ_MAX] = SVT_PASS ? [10, 55] : [MIN_CQ, MAX_CQ];";
    if (updated.split(previousFloor).length !== 2) throw new Error(`${flowName}: installed encoder pass does not match 2026.31`);
    updated = updated.replace(`// ${previousEncoderPassMarker}\n`, `// ${floorEncoderPassMarker}\n`)
      .replace(previousFloor, "  const [PASS_CQ_MIN, PASS_CQ_MAX] = SVT_PASS ? [1, 55] : [MIN_CQ, MAX_CQ];");
  }
  if (updated.includes(`// ${floorEncoderPassMarker}\n`)) {
    const [tempDir, noFallback] = encoderPassEdits.find(([, after]) => after.includes("fallbackToCPUEncoding"));
    if (updated.split(tempDir).length !== 2 || updated.includes(noFallback)) throw new Error(`${flowName}: installed encoder pass does not match 2026.32`);
    updated = updated.replace(`// ${floorEncoderPassMarker}\n`, `// ${encoderPassMarker}\n`).replace(tempDir, noFallback);
  }
  if (updated.includes(encoderPassMarker)) {
    for (const [, after] of encoderPassEdits) {
      if (!updated.includes(after)) throw new Error(`${flowName}: installed encoder pass does not match this release`);
    }
  } else {
    for (const [before, after] of encoderPassEdits) {
      if (updated.split(before).length !== 2) throw new Error(`${flowName}: encoder pass cannot be applied safely`);
      updated = updated.replace(before, after);
    }
  }
  // Both evidence objects name the pass, its encoder and the search bounds actually used.
  const evidenceBefore = "threshold: minScore, cqMin: MIN_CQ, cqMax: MAX_CQ, maximumSourcePercent: MAX_ENCODED_PERCENT,";
  const evidenceAfter = "threshold: minScore, cqMin: PASS_CQ_MIN, cqMax: PASS_CQ_MAX, maximumSourcePercent: SEARCH_MAX_PERCENT, ...(ENCODER_PASS ? { encoderPass: ENCODER_PASS, encoder: SVT_PASS ? 'libsvtav1' : 'av1_nvenc' } : {}),";
  const remaining = updated.split(evidenceBefore).length - 1;
  const done = updated.split(evidenceAfter).length - 1;
  if (remaining + done !== 2) throw new Error(`${flowName}: adaptive evidence cannot carry the encoder pass`);
  return updated.split(evidenceBefore).join(evidenceAfter);
}

// After the adaptive node, a planned SVT-AV1 pass encodes with its own encoder
// and argument nodes; every other job continues to the existing worker checks.
function addEncoderPassBranch(flow) {
  const adaptiveExits = flow.flowEdges.filter(edge => edge.source === adaptiveId && edge.sourceHandle === "1");
  if (adaptiveExits.length !== 1) throw new Error(`${flow.name}: adaptive encode exit must be unique`);
  const workerRouting = adaptiveExits[0].target === encoderPassCheckId
    ? flow.flowEdges.find(edge => edge.source === encoderPassCheckId && edge.sourceHandle === "2")?.target
    : adaptiveExits[0].target;
  const nvencArguments = flow.flowPlugins.filter(plugin => plugin.pluginName === "ffmpegCommandCustomArguments"
    && /-cq\s+\{/.test(plugin.inputsDB?.outputArguments || ""));
  const container = nvencArguments.length === 1
    ? flow.flowEdges.filter(edge => edge.source === nvencArguments[0].id && edge.sourceHandle === "1") : [];
  if (!workerRouting || container.length !== 1) throw new Error(`${flow.name}: encode routing is not in the expected state`);
  const passNodes = new Set([encoderPassCheckId, svtEncoderId, svtArgumentsId]);
  flow.flowPlugins = flow.flowPlugins.filter(plugin => !passNodes.has(plugin.id));
  flow.flowPlugins.push(
    { name: "Media Fidelity: SVT-AV1 pass?", sourceRepo: "Community", pluginName: "checkFlowVariable", version: "1.0.0", fpEnabled: true, id: encoderPassCheckId,
      inputsDB: { variable: "{{args.variables.user.media_fidelity_encoder_pass}}", value: "svt-av1" }, position: { x: 600, y: 470 } },
    { name: "Set Video Encoder (SVT-AV1 pass)", sourceRepo: "Community", pluginName: "ffmpegCommandSetVideoEncoder", version: "1.0.0", fpEnabled: true, id: svtEncoderId,
      inputsDB: { outputCodec: "av1", ffmpegPreset: "veryslow", hardwareType: "auto", ffmpegQuality: "{{{args.variables.user.crf}}}", hardwareEncoding: "false", hardwareDecoding: "false", forceEncoding: "true", ffmpegPresetEnabled: "false", ffmpegQualityEnabled: "false" },
      position: { x: 1560, y: 770 } },
    { name: "Custom Arguments (SVT-AV1 pass)", sourceRepo: "Community", pluginName: "ffmpegCommandCustomArguments", version: "1.0.0", fpEnabled: true, id: svtArgumentsId,
      inputsDB: { outputArguments: svtOutputArguments, inputArguments: "" }, position: { x: 1560, y: 860 } },
  );
  flow.flowEdges = flow.flowEdges.filter(edge => !(edge.source === adaptiveId && edge.sourceHandle === "1") && !passNodes.has(edge.source));
  flow.flowEdges.push(
    { id: "mfc-pass-check", source: adaptiveId, sourceHandle: "1", target: encoderPassCheckId, targetHandle: null },
    { id: "mfc-pass-svt", source: encoderPassCheckId, sourceHandle: "1", target: svtEncoderId, targetHandle: null },
    { id: "mfc-pass-workers", source: encoderPassCheckId, sourceHandle: "2", target: workerRouting, targetHandle: null },
    { id: "mfc-pass-svt-arguments", source: svtEncoderId, sourceHandle: "1", target: svtArgumentsId, targetHandle: null },
    { id: "mfc-pass-svt-container", source: svtArgumentsId, sourceHandle: "1", target: container[0].target, targetHandle: null },
  );
  return flow;
}

function hasEncoderPassBranch(flow) {
  try {
    const copy = structuredClone(flow);
    addEncoderPassBranch(copy);
    const canonical = value => JSON.stringify({
      plugins: value.flowPlugins.filter(plugin => [encoderPassCheckId, svtEncoderId, svtArgumentsId].includes(plugin.id)).map(plugin => [plugin.id, plugin.pluginName, plugin.fpEnabled, plugin.inputsDB]).sort(),
      edges: value.flowEdges.map(edge => [edge.source, edge.sourceHandle, edge.target]).sort(),
    });
    return canonical(copy) === canonical(flow);
  } catch { return false; }
}

// The server has only an NVIDIA GPU. The worker routing still checked for Intel QSV
// and VAAPI first and gated NVENC on an HEVC encoder check, while the Flow
// encodes AV1. Remove the Intel branch (QSV check, VAAPI check, its comment,
// encoder and argument nodes) and check for av1_nvenc instead. The removal only
// happens when the branch has exactly the expected shape.
function alignNvidiaHardwareRouting(flow) {
  const input = plugin => plugin.inputsDB || {};
  const isHardwareTypeCheck = (plugin, value) => plugin.pluginName === "checkFlowVariable"
    && input(plugin).variable === "{{args.nodeHardwareType}}" && input(plugin).value === value;
  const byId = id => flow.flowPlugins.find(plugin => plugin.id === id);
  const outs = id => flow.flowEdges.filter(edge => edge.source === id);
  const target = (id, handle) => {
    const edges = outs(id).filter(edge => edge.sourceHandle === handle);
    return edges.length === 1 ? byId(edges[0].target) : undefined;
  };
  const fail = () => { throw new Error(`${flow.name}: hardware routing is not in the expected state`); };
  const qsvChecks = flow.flowPlugins.filter(plugin => isHardwareTypeCheck(plugin, "qsv,-"));
  if (qsvChecks.length > 1) fail();
  if (qsvChecks.length === 1) {
    const qsvCheck = qsvChecks[0];
    const vaapiCheck = target(qsvCheck.id, "1");
    const nvencCheck = target(qsvCheck.id, "2");
    if (!vaapiCheck || vaapiCheck.pluginName !== "checkNodeHardwareEncoder" || input(vaapiCheck).hardwareEncoder !== "av1_vaapi") fail();
    if (!nvencCheck || !isHardwareTypeCheck(nvencCheck, "nvenc,-") || target(vaapiCheck.id, "2") !== nvencCheck) fail();
    const comment = target(vaapiCheck.id, "1");
    const encoder = comment && comment.pluginName === "comment" ? target(comment.id, "1") : undefined;
    const argumentsNode = encoder ? target(encoder.id, "1") : undefined;
    if (!encoder || encoder.pluginName !== "ffmpegCommandSetVideoEncoder" || input(encoder).hardwareType !== "qsv") fail();
    if (!argumentsNode || argumentsNode.pluginName !== "ffmpegCommandCustomArguments" || !/-hwaccel\s+qsv/.test(input(argumentsNode).inputArguments || "")) fail();
    const removed = new Set([qsvCheck.id, vaapiCheck.id, comment.id, encoder.id, argumentsNode.id]);
    const chain = new Set([`${qsvCheck.id}>${vaapiCheck.id}`, `${qsvCheck.id}>${nvencCheck.id}`, `${vaapiCheck.id}>${comment.id}`, `${vaapiCheck.id}>${nvencCheck.id}`, `${comment.id}>${encoder.id}`, `${encoder.id}>${argumentsNode.id}`]);
    if (outs(comment.id).length !== 1 || outs(encoder.id).length !== 1 || outs(argumentsNode.id).length !== 1
      || outs(qsvCheck.id).length !== 2 || outs(vaapiCheck.id).length !== 2) fail();
    if (flow.flowEdges.some(edge => removed.has(edge.target) && edge.target !== qsvCheck.id && !chain.has(`${edge.source}>${edge.target}`))) fail();
    flow.flowEdges = flow.flowEdges
      .filter(edge => !removed.has(edge.source))
      .map(edge => edge.target === qsvCheck.id ? { ...edge, target: nvencCheck.id } : edge);
    flow.flowPlugins = flow.flowPlugins.filter(plugin => !removed.has(plugin.id));
  }
  if (flow.flowPlugins.some(plugin => (plugin.pluginName === "checkNodeHardwareEncoder" && /vaapi|qsv/.test(input(plugin).hardwareEncoder || ""))
    || (plugin.pluginName === "ffmpegCommandSetVideoEncoder" && ["qsv", "vaapi"].includes(input(plugin).hardwareType)))) fail();
  const nvencChecks = flow.flowPlugins.filter(plugin => isHardwareTypeCheck(plugin, "nvenc,-"));
  if (nvencChecks.length !== 1) fail();
  const encoderCheck = target(nvencChecks[0].id, "1");
  if (!encoderCheck || encoderCheck.pluginName !== "checkNodeHardwareEncoder" || !["hevc_nvenc", "av1_nvenc"].includes(input(encoderCheck).hardwareEncoder)) fail();
  encoderCheck.inputsDB = { ...input(encoderCheck), hardwareEncoder: "av1_nvenc" };
  return flow;
}

function hasNvidiaHardwareRouting(flow) {
  try {
    const copy = structuredClone(flow);
    alignNvidiaHardwareRouting(copy);
    return JSON.stringify(copy) === JSON.stringify(flow);
  } catch { return false; }
}

function extendQualitySearchFloor(code, flowName) {
  if (code.includes(qualitySearchMarker)) {
    if (!code.includes('const MIN_CQ = 18;')) throw new Error(`${flowName}: inconsistent CQ search floor`);
    if (!code.includes("const CACHE_DIR = '/app/configs/vmaf-tools/cache-quality-search-2026.22';")) throw new Error(`${flowName}: inconsistent quality search cache`);
    return code;
  }
  if (!code.includes('const MIN_CQ = 24;')) throw new Error(`${flowName}: unknown CQ search floor`);
  if (!code.includes("const CACHE_DIR = '/app/configs/vmaf-tools/cache';")) throw new Error(`${flowName}: unknown quality search cache`);
  // ab-av1's old key omitted XPSNR options. Isolate this pinned comparison
  // policy from earlier cached measurements without deleting their evidence.
  return code.replace('const MIN_CQ = 24;', `const MIN_CQ = 18; // ${qualitySearchMarker}`)
    .replace("const CACHE_DIR = '/app/configs/vmaf-tools/cache';", "const CACHE_DIR = '/app/configs/vmaf-tools/cache-quality-search-2026.22';");
}

function allowPositiveSavingsSearch(code, flowName) {
  if (code.includes(positiveSavingsMarker)) {
    if (!code.includes('const MAX_ENCODED_PERCENT = 100;')) throw new Error(`${flowName}: inconsistent sample savings policy`);
    return code;
  }
  if (!code.includes('const MAX_ENCODED_PERCENT = 85;')) throw new Error(`${flowName}: unknown sample savings policy`);
  // This is only the sample-search ceiling. The independent final full-file
  // gate still requires output strictly smaller than the original.
  return code.replace('const MAX_ENCODED_PERCENT = 85;', `const MAX_ENCODED_PERCENT = 100; // ${positiveSavingsMarker}`);
}

function alignBalancedQuality(code, flowName) {
  if (code.includes(balancedQualityMarker)) {
    if (!code.includes('const MIN_VMAF = 95;') || !code.includes('const MIN_XPSNR = 41;')) {
      throw new Error(`${flowName}: balanced quality marker has mismatched targets`);
    }
    return code;
  }
  if (!code.includes('const MIN_VMAF = 97;') || !code.includes('const MIN_XPSNR = 42;')) {
    throw new Error(`${flowName}: quality targets cannot be safely updated`);
  }
  return code.replace('const MIN_VMAF = 97;', `const MIN_VMAF = 95; // ${balancedQualityMarker}`)
    .replace('const MIN_XPSNR = 42;', 'const MIN_XPSNR = 41;');
}

function addFinalQualitySafetyMargin(code, flowName) {
  const minScoreDeclaration = "const minScore = isHdr ? MIN_XPSNR : MIN_VMAF;";
  const sampleTargetDeclaration = `const sampleTarget = minScore + (isHdr ? XPSNR_SAMPLE_MARGIN : VMAF_SAMPLE_MARGIN); // ${finalQualityMarginMarker}`;
  const isConsistent = () => code.includes('const MIN_VMAF = 95;')
    && code.includes('const MIN_XPSNR = 41;')
    && code.includes('const VMAF_SAMPLE_MARGIN = 1;')
    && code.includes('const XPSNR_SAMPLE_MARGIN = 0.5;')
    && code.includes(sampleTargetDeclaration)
    && code.includes("isHdr ? '--min-xpsnr' : '--min-vmaf', String(sampleTarget)")
    && code.includes('threshold: minScore')
    && !code.includes('threshold: sampleTarget');

  if (code.includes(finalQualityMarginMarker)) {
    if (!isConsistent()) throw new Error(`${flowName}: inconsistent final-quality safety margin`);
    return code;
  }
  if (!code.includes('const MIN_VMAF = 95;') || !code.includes('const MIN_XPSNR = 41;')
      || !code.includes(minScoreDeclaration) || !code.includes('threshold: minScore')
      || !code.includes("isHdr ? '--min-xpsnr' : '--min-vmaf', String(minScore)")
      || code.includes('sampleTarget') || code.includes('VMAF_SAMPLE_MARGIN') || code.includes('XPSNR_SAMPLE_MARGIN')) {
    throw new Error(`${flowName}: final-quality safety margin cannot be safely added`);
  }
  const updated = code
    .replace(minScoreDeclaration, `${minScoreDeclaration}
const VMAF_SAMPLE_MARGIN = 1;
const XPSNR_SAMPLE_MARGIN = 0.5;
const sampleTarget = minScore + (isHdr ? XPSNR_SAMPLE_MARGIN : VMAF_SAMPLE_MARGIN); // ${finalQualityMarginMarker}`)
    .replace("isHdr ? '--min-xpsnr' : '--min-vmaf', String(minScore)", "isHdr ? '--min-xpsnr' : '--min-vmaf', String(sampleTarget)");
  if (!updated.includes(finalQualityMarginMarker)
      || !updated.includes("isHdr ? '--min-xpsnr' : '--min-vmaf', String(sampleTarget)")) {
    throw new Error(`${flowName}: final-quality safety margin cannot be safely added`);
  }
  return updated;
}

function alignComparisonCalibration(code, flowName) {
  if (code.includes(comparisonCalibrationMarker)) return code;
  const needle = "    args.jobLog(`Adaptieve AV1-analyse:";
  if (!code.includes(needle)) throw new Error(`${flowName}: adaptive comparison settings cannot be safely aligned`);
  return code.replace(needle, `    // ${comparisonCalibrationMarker}
    // Match the independent final check: native frame rate, no scaling, explicit VMAF model.
    cliArgs.push('--vmaf-fps', '0', '--xpsnr-fps', '0', '--vmaf-scale', 'none',
      '--vmaf', 'model=version=vmaf_v0.6.1', '--vmaf', 'n_threads=2');
${needle}`);
}

// The quality search encodes its samples on the GPU but decoded the source on
// the CPU: with HEVC/AV1 sources that cost about 4 cores per sample encode.
// NVDEC output is bit-identical to software decoding (checked with framemd5 on
// 1080p HEVC and 2160p AV1 10-bit), so samples and VMAF/XPSNR scores do not
// change. ffmpeg falls back to software decoding for codecs NVDEC cannot handle.
// The flag goes on the encode input only; ab-av1 still decodes the reference
// for the comparison itself.
function useNvdecForQualitySearch(code, flowName) {
  const line = `    cliArgs.push('--enc-input', 'hwaccel=cuda'); // ${nvdecSearchMarker}`;
  const needle = "    if (isHdr) cliArgs.push('--xpsnr-pix-format', 'yuv420p10le');";
  if (code.includes(nvdecSearchMarker)) {
    if (code.split(nvdecSearchMarker).length !== 2 || !code.includes(`${needle}\n${line}`)) {
      throw new Error(`${flowName}: installed NVDEC search does not match this release`);
    }
    return code;
  }
  if (code.split(needle).length !== 2 || code.includes("'--enc-input'")) {
    throw new Error(`${flowName}: NVDEC search cannot be applied safely`);
  }
  return code.replace(needle, `${needle}\n${line}`);
}

function assertPluginSyntax(code, label) {
  try {
    new Function("module", "require", code);
  } catch (error) {
    throw new Error(`${label}: generated custom function is not valid JavaScript`, { cause: error });
  }
}

function extendAdaptiveAnalysisBudget(code, flowName) {
  if (code.includes(analysisBudgetMarker)) return code;
  const replacements = [
    ["const AB_AV1 = '/app/configs/vmaf-tools/ab-av1';", "const AB_AV1 = '/app/configs/vmaf-tools/ab-av1-mfc-0.11.7.1';"],
    ["const TIMEOUT_MS = 30 * 60 * 1000;", `const TIMEOUT_MS = 90 * 60 * 1000; // ${analysisBudgetMarker}`],
    ["      const stopTimer = setTimeout(() => {", "      let analysisTimedOut = false;\n      const stopTimer = setTimeout(() => {\n        analysisTimedOut = true;"],
    ["reject(new Error(`ab-av1 stopte met code", "reject(new Error(analysisTimedOut ? 'Adaptieve kwaliteitsanalyse overschreed de limiet van 90 minuten; bronbestand behouden.' : `ab-av1 stopte met code"],
  ];
  let updated = code;
  for (const [before, after] of replacements) {
    if (!updated.includes(before)) throw new Error(`${flowName}: adaptive analysis budget cannot be safely updated`);
    updated = updated.replace(before, after);
  }
  assertPluginSyntax(updated, flowName);
  return updated;
}

function enrichAdaptiveEvidence(code, flowName) {
  let updated = code;
  const resolveNeedle = "if (searchError) return resolve({ status: 'unsuitable', searchError, messages });";
  const unsuitableNeedle = "if (result.status === 'unsuitable') {\n      setUserVariable('adaptive_vmaf_status', 'unsuitable');";
  if (!updated.includes("adaptive_quality_evidence")) {
    if (!updated.includes(resolveNeedle) || !updated.includes(unsuitableNeedle)) {
      throw new Error(`${flowName}: adaptive node cannot be safely enriched with preservation evidence`);
    }
    updated = updated
      .replace(resolveNeedle, "if (searchError) return resolve({ status: 'unsuitable', searchError, messages, evidenceLines: stderrTail });")
      .replace(unsuitableNeedle, `if (result.status === 'unsuitable') {
      const observations = [...String(result.evidenceLines || '').matchAll(/\\bcrf\\s+(\\d+(?:\\.\\d+)?)\\s+(VMAF|XPSNR)\\s+([\\d.]+)\\s+predicted video stream size[^\\r\\n]*?\\(([\\d.]+)%\\)/gi)]
        .map((match) => ({ cq: Number(match[1]), score: Number(match[3]), predictedSourcePercent: Number(match[4]) }));
      setUserVariable('adaptive_quality_evidence', JSON.stringify({
        provenance: 'tdarr-flow', quality: observations.length > 0 ? 'exact' : 'partial', metric,
        threshold: minScore, cqMin: MIN_CQ, cqMax: MAX_CQ, maximumSourcePercent: MAX_ENCODED_PERCENT,
        sampleCount: MIN_SAMPLES, sampleDurationSeconds: Number.parseFloat(SAMPLE_DURATION), observations,
      }));
      setUserVariable('adaptive_vmaf_status', 'unsuitable');`);
  }
  if (!updated.includes("adaptive_success_evidence")) {
    const successResolveNeedle = "return resolve({ status: 'success', done });";
    const successVariableNeedle = "setUserVariable('adaptive_pix_fmt', searchPixFmt);";
    if (!updated.includes(successResolveNeedle) || !updated.includes(successVariableNeedle)) {
      throw new Error(`${flowName}: adaptive node cannot be safely enriched with successful sample evidence`);
    }
    updated = updated
      .replace(successResolveNeedle, "return resolve({ status: 'success', done, evidenceLines: stderrTail });")
      .replace(successVariableNeedle, `${successVariableNeedle}
    const adaptive_success_evidence = [...String(result.evidenceLines || '').matchAll(/\\bcrf\\s+(\\d+(?:\\.\\d+)?)\\s+(VMAF|XPSNR)\\s+([\\d.]+)\\s+predicted video stream size[^\\r\\n]*?\\(([\\d.]+)%\\)/gi)]
      .map((match) => ({ cq: Number(match[1]), score: Number(match[3]), predictedSourcePercent: Number(match[4]) }));
    setUserVariable('adaptive_quality_evidence', JSON.stringify({
      provenance: 'tdarr-flow', quality: adaptive_success_evidence.length > 0 ? 'exact' : 'partial', metric,
      threshold: minScore, cqMin: MIN_CQ, cqMax: MAX_CQ, maximumSourcePercent: MAX_ENCODED_PERCENT,
      sampleCount: MIN_SAMPLES, sampleDurationSeconds: Number.parseFloat(SAMPLE_DURATION), observations: adaptive_success_evidence,
    }));`);
  }
  if (!updated.includes(adaptiveEvidenceMarker)) {
    const tailNeedle = "      let stderrTail = '';";
    const chunkNeedle = "        const text = chunk.toString();";
    if (!updated.includes(tailNeedle) || !updated.includes(chunkNeedle) || !updated.includes("evidenceLines: stderrTail")) {
      throw new Error(`${flowName}: adaptive evidence buffering cannot be safely upgraded`);
    }
    updated = updated
      .replace(tailNeedle, `${tailNeedle}
      let adaptiveEvidenceLines = ''; // ${adaptiveEvidenceMarker}`)
      .replace(chunkNeedle, `${chunkNeedle}
        const adaptiveObservationLines = text.split(/\\r?\\n/)
          .filter((line) => /\\bcrf\\s+\\d+(?:\\.\\d+)?\\s+(?:VMAF|XPSNR)\\s+[\\d.]+\\s+predicted video stream size/i.test(line));
        if (adaptiveObservationLines.length > 0) {
          adaptiveEvidenceLines = \`${'${adaptiveEvidenceLines}${adaptiveObservationLines.join("\\n")}\\n'}\`.slice(-131072);
        }`)
      .replaceAll("evidenceLines: stderrTail", "evidenceLines: adaptiveEvidenceLines || stderrTail");
  }
  return updated;
}

function enableBluRayHdr10Base(code, flowName) {
  const marker = 'media-fidelity-bluray-hdr10-base-2026.19';
  if (code.includes(marker)) return code;
  const needle = String.raw`const dolbyVisionHasHdr10Base = /"dv_bl_signal_compatibility_id"\s*:\s*1\b/.test(metadataText);`;
  if (!code.includes(needle)) throw new Error(`${flowName}: Dolby Vision base-layer detection cannot be safely upgraded`);
  return code.replace(needle, String.raw`// media-fidelity-bluray-hdr10-base-2026.19
    // Profile 7 Blu-ray uses compatibility ID 6. Require the same record's base-layer flag.
    const bluRayHdr10Base = [...metadataText.matchAll(/\{[^{}]*\}/g)].some(([record]) => {
      try {
        const dv = JSON.parse(record);
        return dv.dv_profile === 7 && dv.dv_bl_signal_compatibility_id === 6 && dv.bl_present_flag === 1;
      } catch { return false; }
    });
    const dolbyVisionHasHdr10Base = /"dv_bl_signal_compatibility_id"\s*:\s*1\b/.test(metadataText) || bluRayHdr10Base;`);
}

function enableHdr10Fallback(code, flowName) {
  if (code.includes(dynamicHdrPolicyMarker)) return code;
  if (code.includes(previousDynamicHdrPolicyMarker)) {
    if (!code.includes(previousPolicyAssignment)) {
      throw new Error(`${flowName}: installed HDR10 fallback cannot be safely upgraded to the general policy`);
    }
    return code
      .replace(previousDynamicHdrPolicyMarker, dynamicHdrPolicyMarker)
      .replace(previousPolicyAssignment, currentPolicyAssignment);
  }

  const hdrTypeNeedle = `    const hdrType = hasDolbyVision
      ? 'dolby_vision'
      : (hasHdr10Plus ? 'hdr10_plus' : (isPq ? 'hdr10' : (isHlg ? 'hlg' : 'sdr')));`;
  const protectionNeedle = `    if (hasDolbyVision || hasHdr10Plus) {
      setUserVariable('adaptive_vmaf_status', 'protected_dynamic_hdr');
      setUserVariable('adaptive_quality_metric', 'none');
      setUserVariable('adaptive_video_args', '');
      args.jobLog(\`${'${hasDolbyVision ? \'Dolby Vision\' : \'HDR10+\'}'} gedetecteerd. Dynamische HDR-metadata kan in deze AV1/NVENC-route niet verliesvrij worden gegarandeerd; het origineel blijft daarom behouden.\`);
      return finish(2);
    }`;

  if (!code.includes(hdrTypeNeedle) || !code.includes(protectionNeedle)) {
    throw new Error(`${flowName}: dynamic-HDR protection block cannot be safely upgraded to HDR10 fallback`);
  }

  return code
    .replace(hdrTypeNeedle, `    const sourceHdrType = hasDolbyVision
      ? 'dolby_vision'
      : (hasHdr10Plus ? 'hdr10_plus' : (isPq ? 'hdr10' : (isHlg ? 'hlg' : 'sdr')));
    const dolbyVisionHasHdr10Base = /"dv_bl_signal_compatibility_id"\\s*:\\s*1\\b/.test(metadataText);
    const dynamicHdrToHdr10 = isPq && primaries === 'bt2020'
      && (hasHdr10Plus || (hasDolbyVision && dolbyVisionHasHdr10Base));
    const hdrType = dynamicHdrToHdr10 ? 'hdr10' : sourceHdrType; // ${dynamicHdrPolicyMarker}`)
    .replace("    setUserVariable('adaptive_hdr_type', hdrType);", `    setUserVariable('adaptive_source_hdr_type', sourceHdrType);
    setUserVariable('adaptive_hdr_type', hdrType);
    setUserVariable('adaptive_hdr_fallback', dynamicHdrToHdr10 ? 'dynamic-to-hdr10' : 'none');
    ${currentPolicyAssignment}`)
    .replace(protectionNeedle, `    if ((hasDolbyVision || hasHdr10Plus) && !dynamicHdrToHdr10) {
      setUserVariable('adaptive_vmaf_status', 'protected_dynamic_hdr');
      setUserVariable('adaptive_quality_metric', 'none');
      setUserVariable('adaptive_video_args', '');
      args.jobLog(\`${'${sourceHdrType === \'dolby_vision\' ? \'Dolby Vision\' : \'HDR10+\'}'} heeft geen verifieerbare PQ/BT.2020 HDR10-basislaag. Het origineel blijft daarom behouden.\`);
      return finish(2);
    }
    if (dynamicHdrToHdr10) {
      args.jobLog(\`${'${sourceHdrType === \'dolby_vision\' ? \'Dolby Vision\' : \'HDR10+\'}'} wordt volgens beleid teruggebracht naar de HDR10-basislaag; XPSNR en de grootte-eis blijven verplicht.\`);
    }`);
}

function enforceHdr10Playback(code, flowName) {
  const marker = 'media-fidelity-hdr10-playback-2026.20';
  if (code.includes(marker)) return code;
  const baseNeedle = String.raw`const dolbyVisionHasHdr10Base = /"dv_bl_signal_compatibility_id"\s*:\s*1\b/.test(metadataText) || bluRayHdr10Base;`;
  const argsNeedle = "    setUserVariable('adaptive_video_args', outputArgs.join(' '));";
  if (!code.includes(baseNeedle) || !code.includes(argsNeedle)) throw new Error(`${flowName}: HDR10 playback policy cannot be safely installed`);
  return code.replace(baseNeedle, String.raw`// media-fidelity-hdr10-playback-2026.20
    const playbackDoviRecords = [...metadataText.matchAll(/\{[^{}]*\}/g)].flatMap(([record]) => {
      try {
        const dv = JSON.parse(record);
        return Object.hasOwn(dv, 'dv_profile') ? [dv] : [];
      } catch { return []; }
    });`)
    .replace('    });\n    const dynamicHdrToHdr10', `    });
    const playbackDoviIdentities = new Set(playbackDoviRecords.map(dv => JSON.stringify([dv.dv_profile, dv.dv_bl_signal_compatibility_id, dv.bl_present_flag, dv.el_present_flag])));
    const dolbyVisionHasHdr10Base = playbackDoviRecords.length > 0 && playbackDoviIdentities.size === 1 && playbackDoviRecords.every(dv =>
      dv.bl_present_flag === 1 && ((dv.dv_profile === 7 && dv.dv_bl_signal_compatibility_id === 6 && dv.el_present_flag === 1)
        || (dv.dv_profile === 8 && dv.dv_bl_signal_compatibility_id === 1 && dv.el_present_flag === 0)));
    const dynamicHdrToHdr10`)
    .replace('&& (hasHdr10Plus || (hasDolbyVision && dolbyVisionHasHdr10Base));', '&& (hasDolbyVision ? dolbyVisionHasHdr10Base : hasHdr10Plus);')
    .replace(argsNeedle, `    if (dynamicHdrToHdr10 && hasDolbyVision) {
      outputArgs.push('-bsf:v dovi_rpu=strip=1');
      setUserVariable('adaptive_dolby_vision_removed', 'true');
    } else setUserVariable('adaptive_dolby_vision_removed', 'false');
${argsNeedle}`);
}

function validateHdr10Playback(code, flowName) {
  const marker = 'media-fidelity-hdr10-playback-2026.20';
  if (code.includes(marker)) return code;
  const needle = '      const frameText = JSON.stringify(frameProbe).toLowerCase();';
  if (!code.includes(needle)) throw new Error(`${flowName}: HDR10 playback validator cannot be safely installed`);
  return code.replace(needle, `${needle}
      // ${marker}
      const outputDolbyMetadata = JSON.stringify(video.side_data_list || []).toLowerCase() + frameText;
      if (String(user.adaptive_dolby_vision_removed) === 'true' && /dovi|dolby[ ._-]?vision/.test(outputDolbyMetadata)) {
        throw new Error('Dolby Vision-metadata resteert in de HDR10-uitvoer; bron behouden');
      }`);
}

function requireOnlyMeaningfulContentLight(code, flowName) {
  if (code.includes(meaningfulContentLightMarker)) return code;
  const sourceNeedle = "    const hasContentLight = /content light level metadata/.test(metadataText);";
  const validatorNeedle = "      if (String(user.adaptive_source_content_light) === 'true' && !/content light level metadata/.test(frameText)) throw new Error('MaxCLL/MaxFALL-metadata ontbreekt in de AV1-uitvoer');";
  let updated = code;
  if (updated.includes(sourceNeedle)) {
    updated = updated.replace(sourceNeedle, `    const sourceContentLightValues = [...metadataText.matchAll(/\"(?:max_content|max_average|maxcll|maxfall)\"\\s*:\\s*\"?(\\d+(?:\\.\\d+)?)/g)]
      .map((match) => Number(match[1]));
    const hasContentLight = sourceContentLightValues.some((value) => Number.isFinite(value) && value > 0); // ${meaningfulContentLightMarker}`);
  }
  if (updated.includes(validatorNeedle)) {
    updated = updated.replace(validatorNeedle, `      const outputContentLightValues = [...frameText.matchAll(/\"(?:max_content|max_average|maxcll|maxfall)\"\\s*:\\s*\"?(\\d+(?:\\.\\d+)?)/g)]
        .map((match) => Number(match[1]));
      const outputHasMeaningfulContentLight = outputContentLightValues.some((value) => Number.isFinite(value) && value > 0); // ${meaningfulContentLightMarker}
      if (String(user.adaptive_source_content_light) === 'true' && !outputHasMeaningfulContentLight) throw new Error('Betekenisvolle MaxCLL/MaxFALL-metadata ontbreekt in de AV1-uitvoer');`);
  }
  if (!updated.includes(meaningfulContentLightMarker)) throw new Error(`${flowName}: content-light policy cannot be safely upgraded`);
  return updated;
}

function normalizeContradictorySdrColor(code, flowName) {
  if (code.includes(sdrColorNormalizationMarker)) return code;
  const hdrNeedle = "    const isHdr = isPq || isHlg;";
  const outputNeedle = `    if (isHdr) {
      const safeRange = safeColorValue(colorRange, ['tv', 'pc'], 'tv');`;
  const cliNeedle = "    if (isHdr) cliArgs.push('--xpsnr-pix-format', 'yuv420p10le');";
  if (!code.includes(hdrNeedle) || !code.includes(outputNeedle) || !code.includes(cliNeedle)) {
    throw new Error(`${flowName}: contradictory SDR color policy cannot be safely upgraded`);
  }
  return code
    .replace(hdrNeedle, `${hdrNeedle}
    const normalizeSdrToBt709 = !isHdr && !pixFmt.startsWith('gbr') && colorSpace === 'gbr'; // ${sdrColorNormalizationMarker}`)
    .replace(outputNeedle, `    if (normalizeSdrToBt709) {
      outputArgs.push('-color_range tv', '-color_primaries bt709', '-color_trc bt709', '-colorspace bt709');
      args.jobLog('Tegenstrijdige SDR-kleurmetadata (YUV met GBR-matrix) wordt veilig genormaliseerd naar BT.709.');
    }
    if (isHdr) {
      const safeRange = safeColorValue(colorRange, ['tv', 'pc'], 'tv');`)
    .replace(cliNeedle, `${cliNeedle}
    if (normalizeSdrToBt709) {
      cliArgs.push('--enc', 'color_range=tv', '--enc', 'color_primaries=bt709', '--enc', 'color_trc=bt709', '--enc', 'colorspace=bt709');
    }`);
}

async function crud(data) {
  const response = await fetch(`${tdarrUrl}/api/v2/cruddb`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Tdarr returned HTTP ${response.status}: ${text}`);
  try { return JSON.parse(text); } catch { return text; }
}

function updateFlow(flow) {
  alignNvidiaHardwareRouting(flow);
  disableCpuEncodeFallback(flow);
  alignNvencFrameCadence(flow);
  alignEncodeFailureHandling(flow);
  addEncoderPassBranch(flow);
  const requiredNodes = new Set(flow.flowPlugins.map((plugin) => plugin.id));
  const replacementExits = flow.flowEdges.filter(edge => edge.source === "xG56Of7cp" && edge.sourceHandle === "1");
  if (replacementExits.length !== 1) throw new Error("Replacement success exit must be unique");
  const completionTarget = replacementExits[0].target === completionId
    ? flow.flowEdges.find(edge => edge.source === completionId && edge.sourceHandle === "1")?.target
    : replacementExits[0].target;
  if (!completionTarget) throw new Error("Missing post-replacement continuation");
  flow.flowPlugins = flow.flowPlugins.filter(plugin => plugin.id !== completionId);
  flow.flowPlugins.push({ id: completionId, name: "Confirm Media Fidelity replacement", sourceRepo: "Community", pluginName: "customFunction", version: "1.0.0", fpEnabled: true, inputsDB: { code: completionCode }, position: { x: 960, y: 520 } });
  flow.flowEdges = flow.flowEdges.filter(edge => edge.source !== completionId && !(edge.source === "xG56Of7cp" && edge.sourceHandle === "1"));
  flow.flowEdges.push(
    { id: "mfc-complete-input", source: "xG56Of7cp", sourceHandle: "1", target: completionId, targetHandle: null },
    { id: "mfc-complete-success", source: completionId, sourceHandle: "1", target: completionTarget, targetHandle: null },
    { id: "mfc-complete-failure", source: completionId, sourceHandle: "4", target: failureReporterId, targetHandle: null },
  );
  for (const nodeId of [adaptiveId, validatorId, compareFileSizeId, keepOriginalId, failFlowId]) {
    if (!requiredNodes.has(nodeId)) throw new Error(`${flow.name}: required node ${nodeId} is missing`);
  }
  const oldKeepEdges = flow.flowEdges.filter((edge) => edge.source === adaptiveId && edge.sourceHandle === "2");
  if (oldKeepEdges.length !== 1 || oldKeepEdges[0].target !== keepOriginalId) {
    const alreadyConfigured = oldKeepEdges.length === 1 && oldKeepEdges[0].target === reporterId;
    if (!alreadyConfigured) throw new Error(`${flow.name}: adaptive keep branch is not in the expected state`);
  }
  const existingReporter = flow.flowPlugins.find((plugin) => plugin.id === reporterId);
  const existingQualityReporter = flow.flowPlugins.find((plugin) => plugin.id === qualityReporterId);
  const existingFailureReporter = flow.flowPlugins.find((plugin) => plugin.id === failureReporterId);
  const adaptivePlugin = flow.flowPlugins.find((plugin) => plugin.id === adaptiveId);
  const validatorPlugin = flow.flowPlugins.find((plugin) => plugin.id === validatorId);
  if (!existingQualityReporter) throw new Error(`${flow.name}: required quality reporter ${qualityReporterId} is missing`);
  let adaptiveCode = adaptivePlugin.inputsDB.code;
  for (const upgrade of [enrichAdaptiveEvidence, enableHdr10Fallback, enableBluRayHdr10Base, enforceHdr10Playback, requireOnlyMeaningfulContentLight, normalizeContradictorySdrColor, alignComparisonCalibration, extendAdaptiveAnalysisBudget, alignBalancedQuality, allowPositiveSavingsSearch, extendQualitySearchFloor, addFinalQualitySafetyMargin, useNvdecForQualitySearch, useGpuVmafForQualitySearch, allowEmptySubtitleStreams]) {
    adaptiveCode = upgrade(adaptiveCode, flow.name);
  }
  adaptiveCode = installAdaptiveRetryHook(adaptiveCode, flow.name);
  adaptiveCode = installEncoderPass(adaptiveCode, flow.name);
  const validatorCode = validateHdr10Playback(requireOnlyMeaningfulContentLight(validatorPlugin.inputsDB.code, flow.name), flow.name);
  assertPluginSyntax(adaptiveCode, `${flow.name} adaptive node`);
  assertPluginSyntax(validatorCode, `${flow.name} validator node`);
  assertPluginSyntax(reporterCode, `${flow.name} preservation reporter`);
  assertPluginSyntax(qualityReporterCode, `${flow.name} quality reporter`);
  assertPluginSyntax(failureReporterCode, `${flow.name} failure reporter`);
  assertPluginSyntax(sizePreservationMarkerCode, `${flow.name} output-size preservation marker`);
  assertPluginSyntax(notifyFallbackCode, `${flow.name} library notify fallback`);
  adaptivePlugin.inputsDB = { ...adaptivePlugin.inputsDB, code: adaptiveCode };
  validatorPlugin.inputsDB = { ...validatorPlugin.inputsDB, code: validatorCode };
  const reporter = {
    name: "Report Media Fidelity preservation decision",
    sourceRepo: "Community",
    pluginName: "customFunction",
    version: "1.0.0",
    inputsDB: { code: reporterCode },
    fpEnabled: true,
    id: reporterId,
    position: existingReporter?.position ?? { x: 540, y: 410 },
  };
  flow.flowPlugins = [...flow.flowPlugins.filter((plugin) => plugin.id !== reporterId), reporter];
  flow.flowPlugins = [...flow.flowPlugins.filter((plugin) => plugin.id !== qualityReporterId), {
    ...existingQualityReporter,
    name: "Report Media Fidelity quality result",
    inputsDB: { ...existingQualityReporter.inputsDB, code: qualityReporterCode },
    fpEnabled: true,
  }];
  flow.flowPlugins = [...flow.flowPlugins.filter((plugin) => plugin.id !== failureReporterId), {
    name: "Report Media Fidelity failure diagnostics", sourceRepo: "Community", pluginName: "customFunction",
    version: "1.0.0", inputsDB: { code: failureReporterCode }, fpEnabled: true, id: failureReporterId,
    position: existingFailureReporter?.position ?? { x: 760, y: 520 },
  }];
  const existingSizeMarker = flow.flowPlugins.find((plugin) => plugin.id === sizePreservationMarkerId);
  flow.flowPlugins = [...flow.flowPlugins.filter((plugin) => plugin.id !== sizePreservationMarkerId), {
    name: "Mark actual output-size preservation", sourceRepo: "Community", pluginName: "customFunction",
    version: "1.0.0", inputsDB: { code: sizePreservationMarkerCode }, fpEnabled: true, id: sizePreservationMarkerId,
    position: existingSizeMarker?.position ?? { x: 620, y: 360 },
  }];
  // Sonarr/Radarr notify runs after the confirmed replacement; its error edge ends
  // the job successfully instead of failing a finished conversion.
  const notifyIds = flow.flowPlugins.filter((plugin) => plugin.pluginName === notifyPluginName).map((plugin) => plugin.id);
  const existingNotifyFallback = flow.flowPlugins.find((plugin) => plugin.id === notifyFallbackId);
  flow.flowPlugins = flow.flowPlugins.filter((plugin) => plugin.id !== notifyFallbackId);
  if (notifyIds.length > 0) {
    flow.flowPlugins.push({
      name: "Library notify fallback", sourceRepo: "Community", pluginName: "customFunction",
      version: "1.0.0", inputsDB: { code: notifyFallbackCode }, fpEnabled: true, id: notifyFallbackId,
      position: existingNotifyFallback?.position ?? { x: 1180, y: 640 },
    });
  }
  flow.flowEdges = flow.flowEdges.filter((edge) => !(notifyIds.includes(edge.source) && edge.sourceHandle === "err1") && edge.source !== notifyFallbackId);
  for (const notifyId of notifyIds) {
    flow.flowEdges.push({ source: notifyId, sourceHandle: "err1", target: notifyFallbackId, targetHandle: null, id: `mfc-notify-fallback-${notifyId}` });
  }
  const failureInputs = flow.flowEdges.filter((edge) => edge.target === failFlowId && edge.source !== failureReporterId && edge.source !== reporterId);
  flow.flowEdges = flow.flowEdges.filter((edge) => !(
    (edge.source === adaptiveId && edge.sourceHandle === "2")
    || edge.source === reporterId
    || (edge.source === qualityReporterId && edge.sourceHandle === "2")
    || edge.source === failureReporterId
    || edge.source === sizePreservationMarkerId
    || (edge.source === compareFileSizeId && (edge.sourceHandle === "2" || edge.sourceHandle === "3"))
    || (edge.target === failFlowId && edge.source !== failureReporterId)
  ));
  for (const edge of failureInputs) flow.flowEdges.push({ ...edge, target: failureReporterId, targetHandle: null });
  flow.flowEdges.push(
    { source: adaptiveId, sourceHandle: "2", target: reporterId, targetHandle: null, id: "mfc-preservation-input" },
    { source: reporterId, sourceHandle: "1", target: keepOriginalId, targetHandle: null, id: "mfc-preservation-success" },
    { source: reporterId, sourceHandle: "4", target: failureReporterId, targetHandle: null, id: "mfc-preservation-error" },
    { source: qualityReporterId, sourceHandle: "2", target: keepOriginalId, targetHandle: null, id: "mfc-quality-retain-original" },
    { source: compareFileSizeId, sourceHandle: "2", target: sizePreservationMarkerId, targetHandle: null, id: "mfc-size-outside-range-2" },
    { source: compareFileSizeId, sourceHandle: "3", target: sizePreservationMarkerId, targetHandle: null, id: "mfc-size-outside-range-3" },
    { source: sizePreservationMarkerId, sourceHandle: "1", target: reporterId, targetHandle: null, id: "mfc-size-preservation-report" },
    { source: failureReporterId, sourceHandle: "1", target: failFlowId, targetHandle: null, id: "mfc-failure-recorded" },
    { source: failureReporterId, sourceHandle: "4", target: failFlowId, targetHandle: null, id: "mfc-failure-report-error" },
  );
  reportFailedReplacement(flow);
  return flow;
}

// Without this edge a failed replacement (a full disk) ends the job before anything is reported, and the approved
// run stays open in the dashboard.
function reportFailedReplacement(flow) {
  flow.flowEdges = flow.flowEdges.filter((edge) => !(edge.source === "xG56Of7cp" && edge.sourceHandle === "err1"));
  flow.flowEdges.push({ source: "xG56Of7cp", sourceHandle: "err1", target: failureReporterId, targetHandle: null, id: "mfc-replacement-error" });
  return flow;
}

function withoutLocalBlock(code) {
  const source = String(code || "").replace(/\r\n/g, "\n");
  const index = source.search(localBlockMarker);
  return index < 0 ? source : source.slice(0, index);
}

function hasFailedReplacementReport(flow) {
  const errorEdges = flow.flowEdges.filter((edge) => edge.source === "xG56Of7cp" && edge.sourceHandle === "err1");
  return errorEdges.length === 1 && errorEdges[0].target === failureReporterId;
}

function isReady(flow) {
  if (!flow.flowPlugins.some(plugin => plugin.id === adaptiveId && plugin.inputsDB?.code?.includes(`// ${attachmentGuardMarker}`))) return false;
  if (!flow.flowPlugins.some(plugin => plugin.id === adaptiveId && plugin.inputsDB?.code?.includes(positiveSavingsMarker) && plugin.inputsDB?.code?.includes(qualitySearchMarker) && plugin.inputsDB?.code?.includes(finalQualityMarginMarker))) return false;
  if (!flow.flowPlugins.some(plugin => plugin.id === adaptiveId && normalizeCode(withoutLocalBlock(plugin.inputsDB?.code)).endsWith(normalizeCode(retryHook)))) return false;
  if (!hasAlignedNvencFrameCadence(flow)) return false;
  if (!hasSafeEncodeFailureHandling(flow)) return false;
  if (!hasEncoderPassBranch(flow)) return false;
  if (!flow.flowPlugins.some(plugin => plugin.id === adaptiveId && plugin.inputsDB?.code?.includes(`// ${encoderPassMarker}`)
    && plugin.inputsDB.code.includes("encoderPass: ENCODER_PASS"))) return false;
  const replacementInputs = flow.flowEdges.filter((edge) => edge.target === "xG56Of7cp");
  const keepOriginalInputs = flow.flowEdges.filter((edge) => edge.target === keepOriginalId);
  const failureOutputs = flow.flowEdges.filter((edge) => edge.source === failureReporterId);
  const replaceSuccess = flow.flowEdges.filter(edge => edge.source === "xG56Of7cp" && edge.sourceHandle === "1");
  const sizeCheckNonPassOutputs = flow.flowEdges.filter((edge) => edge.source === compareFileSizeId && (edge.sourceHandle === "2" || edge.sourceHandle === "3"));
  const notifyIds = flow.flowPlugins.filter((plugin) => plugin.pluginName === notifyPluginName).map((plugin) => plugin.id);
  const notifyFallbackReady = notifyIds.length === 0 || (
    flow.flowPlugins.some((plugin) => plugin.id === notifyFallbackId && plugin.fpEnabled !== false && normalizeCode(plugin.inputsDB?.code) === normalizeCode(notifyFallbackCode))
    && !flow.flowEdges.some((edge) => edge.source === notifyFallbackId)
    && notifyIds.every((id) => {
      const errorEdges = flow.flowEdges.filter((edge) => edge.source === id && edge.sourceHandle === "err1");
      return errorEdges.length === 1 && errorEdges[0].target === notifyFallbackId;
    }));
  return notifyFallbackReady && flow.flowPlugins.some((plugin) => plugin.id === reporterId && plugin.fpEnabled !== false && normalizeCode(plugin.inputsDB?.code) === normalizeCode(reporterCode))
    && flow.flowPlugins.some(plugin => plugin.id === completionId && plugin.fpEnabled !== false && normalizeCode(plugin.inputsDB?.code) === normalizeCode(completionCode))
    && replaceSuccess.length === 1 && replaceSuccess[0].target === completionId
    && flow.flowEdges.some(edge => edge.source === completionId && edge.sourceHandle === "4" && edge.target === failureReporterId)
    && flow.flowPlugins.some((plugin) => plugin.id === qualityReporterId && plugin.fpEnabled !== false && normalizeCode(plugin.inputsDB?.code) === normalizeCode(qualityReporterCode))
    && flow.flowPlugins.some((plugin) => plugin.id === failureReporterId && plugin.fpEnabled !== false && normalizeCode(plugin.inputsDB?.code) === normalizeCode(failureReporterCode))
    && flow.flowPlugins.some((plugin) => plugin.id === sizePreservationMarkerId && plugin.fpEnabled !== false && normalizeCode(plugin.inputsDB?.code) === normalizeCode(sizePreservationMarkerCode))
    && flow.flowPlugins.some((plugin) => plugin.id === adaptiveId && plugin.inputsDB?.code?.includes("adaptive_quality_evidence") && plugin.inputsDB.code.includes("adaptive_success_evidence") && plugin.inputsDB.code.includes(adaptiveEvidenceMarker) && plugin.inputsDB.code.includes(dynamicHdrPolicyMarker) && plugin.inputsDB.code.includes("media-fidelity-bluray-hdr10-base-2026.19") && plugin.inputsDB.code.includes(meaningfulContentLightMarker) && plugin.inputsDB.code.includes(sdrColorNormalizationMarker) && plugin.inputsDB.code.includes(comparisonCalibrationMarker))
    && flow.flowPlugins.some((plugin) => plugin.id === adaptiveId && plugin.inputsDB?.code?.includes(analysisBudgetMarker))
    && flow.flowPlugins.some((plugin) => plugin.id === adaptiveId && plugin.inputsDB?.code?.includes(balancedQualityMarker))
    && flow.flowPlugins.some((plugin) => plugin.id === validatorId && plugin.inputsDB?.code?.includes(meaningfulContentLightMarker) && plugin.inputsDB.code.includes("media-fidelity-hdr10-playback-2026.20"))
    && flow.flowPlugins.some((plugin) => plugin.id === adaptiveId && plugin.inputsDB?.code?.includes("media-fidelity-hdr10-playback-2026.20"))
    && flow.flowEdges.some((edge) => edge.source === adaptiveId && edge.sourceHandle === "2" && edge.target === reporterId)
    && replacementInputs.length === 1 && replacementInputs[0].source === qualityReporterId && replacementInputs[0].sourceHandle === "1"
    && keepOriginalInputs.filter((edge) => edge.source === reporterId && edge.sourceHandle === "1").length === 1
    && keepOriginalInputs.filter((edge) => edge.source === qualityReporterId && edge.sourceHandle === "2").length === 1
    && keepOriginalInputs.every((edge) => (edge.source === reporterId && edge.sourceHandle === "1") || (edge.source === qualityReporterId && edge.sourceHandle === "2") || (edge.source === "_72TLHxLc" && edge.sourceHandle === "1"))
    && flow.flowEdges.some((edge) => edge.source === reporterId && edge.sourceHandle === "4" && edge.target === failureReporterId)
    && sizeCheckNonPassOutputs.length === 2
    && sizeCheckNonPassOutputs.every((edge) => edge.target === sizePreservationMarkerId)
    && flow.flowEdges.some((edge) => edge.source === sizePreservationMarkerId && edge.sourceHandle === "1" && edge.target === reporterId)
    && failureOutputs.length === 2
    && failureOutputs.every((edge) => edge.target === failFlowId)
    && failureOutputs.some((edge) => edge.sourceHandle === "1")
    && failureOutputs.some((edge) => edge.sourceHandle === "4");
}

// Releases from 2026.34 on also require the NVDEC quality search, from 2026.35
// on also the NVIDIA-only hardware routing, from 2026.36 on also the GPU VMAF
// quality search, from 2026.38 on also no CPU re-encode after an NVENC error,
// from 2026.39 on also no empty-stream stop for sources with subtitle tracks,
// from 2026.40 on also the bounded metric retry for the CUDA allocator assertion,
// from 2026.41 on also a report when replacing the original fails.
// Kept apart from
// isReady so the readiness contract of earlier releases stays testable as is.
function hasNvdecQualitySearch(flow) {
  return flow.flowPlugins.some(plugin => plugin.id === adaptiveId
    && String(plugin.inputsDB?.code || "").split(nvdecSearchMarker).length === 2);
}

function isCurrent(flow) {
  return isReady(flow) && hasNvdecQualitySearch(flow) && hasNvidiaHardwareRouting(flow) && hasGpuVmafQualitySearch(flow) && hasNoCpuEncodeFallback(flow) && hasEmptySubtitleGuard(flow) && hasFailedReplacementReport(flow);
}

async function assertNoActiveWorkers(baseUrl = tdarrUrl, fetchImpl = fetch) {
  const response = await fetchImpl(`${baseUrl}/api/v2/get-nodes`);
  const text = await response.text();
  if (!response.ok) throw new Error(`Tdarr node lookup returned HTTP ${response.status}: ${text}`);
  let nodes;
  try { nodes = JSON.parse(text); } catch { throw new Error("Tdarr node lookup returned invalid JSON"); }
  if (!nodes || Array.isArray(nodes) || typeof nodes !== "object" || Object.keys(nodes).length === 0
    || Object.values(nodes).some(node => !node || typeof node !== "object" || !node.workers || Array.isArray(node.workers) || typeof node.workers !== "object")) {
    throw new Error("Tdarr returned an unknown node/worker structure; maintenance cannot be verified");
  }
  const active = Object.values(nodes && typeof nodes === "object" ? nodes : {})
    .flatMap((node) => Object.values(node && typeof node === "object" && node.workers && typeof node.workers === "object" ? node.workers : {}))
    .filter((worker) => worker && typeof worker === "object");
  if (active.length > 0) {
    throw new Error(`Refusing to update live Flows while ${active.length} Tdarr worker(s) are active; wait for an idle node and retry`);
  }
  if (Object.values(nodes).some(node => node.nodePaused !== true)) throw new Error("All nodes must be paused for maintenance before writing Flows");
}

async function main() {
  const flows = await crud({ collection: "FlowsJSONDB", mode: "getAll" });
  const targets = flows.filter((flow) => flowIds.has(flow._id));
  if (targets.length !== flowIds.size) throw new Error(`Expected ${flowIds.size} target flows, found ${targets.length}`);
  const updated = targets.map((flow) => updateFlow(structuredClone(flow)));
  if (updated.some(flow => !isCurrent(flow))) throw new Error("Generated Flow failed readiness; refusing writes");
  if (!apply) {
    console.log(JSON.stringify(updated.map((flow, index) => ({
      id: flow._id,
      name: flow.name,
      ready: isCurrent(flow),
      changed: JSON.stringify(flow) !== JSON.stringify(targets[index]),
    })), null, 2));
    console.log("Dry run only; pass --apply to write both flow documents.");
    return;
  }
  await assertNoActiveWorkers();
  for (const flow of updated) {
    await assertNoActiveWorkers();
    await crud({ collection: "FlowsJSONDB", mode: "update", docID: flow._id, obj: flow });
  }
  const verified = await crud({ collection: "FlowsJSONDB", mode: "getAll" });
  const results = verified.filter((flow) => flowIds.has(flow._id)).map((flow) => ({ id: flow._id, name: flow.name, ready: isCurrent(flow) }));
  if (results.length !== flowIds.size || results.some((flow) => !flow.ready)) throw new Error("Flow write completed but verification failed");
  console.log(JSON.stringify(results, null, 2));
}

if (require.main === module) {
  if (!tdarrUrl) {
    throw new Error("Usage: node install-preservation-flow.js --url=http://tdarr:8265 [--apply]");
  }
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  });
}

module.exports = { installedLocalBlock, reportFailedReplacement, hasFailedReplacementReport, allowEmptySubtitleStreams, hasEmptySubtitleGuard, disableCpuEncodeFallback, hasNoCpuEncodeFallback, useGpuVmafForQualitySearch, hasGpuVmafQualitySearch, alignNvidiaHardwareRouting, hasNvidiaHardwareRouting, useNvdecForQualitySearch, hasNvdecQualitySearch, isCurrent, addEncoderPassBranch, hasEncoderPassBranch, installEncoderPass, installAttachmentGuard, addFinalQualitySafetyMargin, extendQualitySearchFloor, allowPositiveSavingsSearch, enforceHdr10Playback, validateHdr10Playback, enableBluRayHdr10Base, alignNvencFrameCadence, hasAlignedNvencFrameCadence, alignEncodeFailureHandling, hasSafeEncodeFailureHandling, alignBalancedQuality, alignComparisonCalibration, assertNoActiveWorkers, enableHdr10Fallback, enrichAdaptiveEvidence, extendAdaptiveAnalysisBudget, installAdaptiveRetryHook, isReady, normalizeContradictorySdrColor, requireOnlyMeaningfulContentLight, updateFlow };
