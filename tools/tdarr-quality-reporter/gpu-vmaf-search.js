// The quality search compared every sample with libvmaf on the CPU (about 3
// cores per search). ab-av1-mfc computes the same VMAF v0.6.1 score with
// libvmaf_cuda when AB_AV1_VMAF_CUDA_FFMPEG names an ffmpeg built with it
// (see tools/ab-av1). Frames are still decoded and converted on the CPU and
// uploaded just before the comparison, so frame pairing and pixel format do
// not change. Calibrated on the server against the CPU path (see README).
// 2026.36 used ab-av1-mfc 0.11.7.2, which also sent 10-bit comparisons to
// libvmaf_cuda; FFmpeg 8.1 rejects yuv420p10le there, so every 10-bit search
// failed. 2026.37 uses 0.11.7.3: only 8-bit 4:2:0 comparisons run on the GPU,
// all others keep CPU libvmaf.
// Without that ffmpeg the search stays on the CPU. XPSNR (HDR) is unchanged,
// and the independent final check keeps using CPU libvmaf on purpose.
const releases = {
  "2026.36": { abAv1: "ab-av1-mfc-0.11.7.2", gpuLog: "'VMAF-steekproeven op de GPU (libvmaf_cuda).'" },
  "2026.37": { abAv1: "ab-av1-mfc-0.11.7.3", gpuLog: "'VMAF-steekproeven: 8-bit op de GPU (libvmaf_cuda), andere formaten op de CPU.'" },
  "2026.40": { abAv1: "ab-av1-mfc-0.11.7.3", gpuLog: "'VMAF-steekproeven: 8-bit op de GPU (libvmaf_cuda), andere formaten op de CPU.'" },
};
const currentRelease = "2026.40";
const markerFor = release => `media-fidelity-gpu-vmaf-search-${release}`;
const gpuVmafSearchMarker = markerFor(currentRelease);

function gpuVmafEditsFor(release) {
  const { abAv1, gpuLog } = releases[release];
  const edits = [
    ["  const AB_AV1 = '/app/configs/vmaf-tools/ab-av1-mfc-0.11.7.1';\n",
      `  const AB_AV1 = '/app/configs/vmaf-tools/${abAv1}'; // ${markerFor(release)}
  const VMAF_CUDA_FFMPEG = '/app/configs/vmaf-tools/ffmpeg-vmafcuda-n8.1/bin/ffmpeg';
`],
    ["    await fs.promises.access(AB_AV1, fs.constants.X_OK);\n",
      `    await fs.promises.access(AB_AV1, fs.constants.X_OK);
    const vmafOnGpu = await fs.promises.access(VMAF_CUDA_FFMPEG, fs.constants.X_OK).then(() => true, () => false);
`],
  ];
  const promiseStart = "    const result = await new Promise((resolve, reject) => {\n";
  const log = `    args.jobLog(vmafOnGpu ? ${gpuLog} : 'VMAF-steekproeven op de CPU (libvmaf_cuda niet beschikbaar).');\n`;
  if (release !== currentRelease) return [...edits,
    [promiseStart, log + promiseStart],
    ["XDG_CACHE_HOME: CACHE_DIR },", "XDG_CACHE_HOME: CACHE_DIR, ...(vmafOnGpu ? { AB_AV1_VMAF_CUDA_FFMPEG: VMAF_CUDA_FFMPEG } : {}) },"],
  ];
  // The timeout expression belongs to the installed pass (90 min, or 3x for SVT).
  // Both attempts receive the remainder of the same monotonic budget.
  edits.push([promiseStart, log + `    const clock = require('node:perf_hooks').performance;
    const started = clock.now();
    let deadline;
    const budgetError = () => new Error('De tijdslimiet voor de adaptieve kwaliteitsanalyse is bereikt; bronbestand behouden.');
    const startBudgetTimer = (stop, duration) => {
      deadline = started + duration;
      return setTimeout(stop, Math.max(0, deadline - clock.now()));
    };
    const allocatorAssertion = /ffmpeg: \\.\\.\\/src\\/cuda\\/common\\.c:166: vmaf_cuda_buffer_alloc: Assertion ['\\x60]0' failed\\./;
    const searchEnv = { ...process.env };
    delete searchEnv.AB_AV1_VMAF_CUDA_FFMPEG;
    const runSearch = (gpuMetric) => new Promise((resolve, reject) => {
`],
    ["env: { ...process.env, PATH: `\${FFMPEG_BIN}:\${process.env.PATH || ''}`, XDG_CACHE_HOME: CACHE_DIR },",
      "env: { ...searchEnv, PATH: `\${FFMPEG_BIN}:\${process.env.PATH || ''}`, XDG_CACHE_HOME: CACHE_DIR, ...(gpuMetric ? { AB_AV1_VMAF_CUDA_FFMPEG: VMAF_CUDA_FFMPEG } : {}) },"],
    ["      let stderrTail = '';", "      let allocatorFailed = false;\n      let stderrTail = '';"],
    ["      const stopTimer = setTimeout(() => {", "      const stopTimer = startBudgetTimer(() => {"],
    ["        const text = chunk.toString();", "        const text = chunk.toString();\n        allocatorFailed ||= allocatorAssertion.test(stderrTail.slice(-120) + text);"],
    ["        const done = messages.find(", "        if (analysisTimedOut || clock.now() >= deadline) return reject(budgetError());\n        const done = messages.find("],
    ["        if (searchError) return resolve(", `        if (allocatorFailed || allocatorAssertion.test(searchError?.message || '')) {
          if (!signal && gpuMetric && !isHdr && searchPixFmt === 'yuv420p') return resolve({ status: 'cuda-allocator-failed' });
          return reject(new Error('CUDA VMAF-geheugenallocatie mislukt; bronbestand behouden.'));
        }
        if (searchError) return resolve(`],
    ["    if (result.status === 'unsuitable') {", `    let result = await runSearch(vmafOnGpu);
    if (result.status === 'cuda-allocator-failed') {
      if (clock.now() >= deadline) throw budgetError();
      args.jobLog('CUDA VMAF-geheugenallocatie mislukt. Dezelfde kwaliteitszoekstap wordt eenmaal met CPU-libvmaf gemeten.');
      result = await runSearch(false);
    }
    if (result.status === 'unsuitable') {`],
  );
  return edits;
}

const isInstalled = (source, release) => source.split(markerFor(release)).length === 2
  && gpuVmafEditsFor(release).every(([, after]) => source.split(after).length === 2);

function useGpuVmafForQualitySearch(code, flowName) {
  let source = String(code || "");
  const marked = Object.keys(releases).filter(release => source.includes(markerFor(release)));
  if (marked.includes(currentRelease)) {
    if (marked.length !== 1 || !isInstalled(source, currentRelease)) {
      throw new Error(`${flowName}: installed GPU VMAF search does not match this release`);
    }
    return source;
  }
  if (marked.length) {
    const [previous] = marked;
    if (marked.length !== 1 || !isInstalled(source, previous)) throw new Error(`${flowName}: installed GPU VMAF search ${previous} cannot be upgraded safely`);
    for (const [before, after] of gpuVmafEditsFor(previous).reverse()) source = source.replace(after, () => before);
  }
  const edits = gpuVmafEditsFor(currentRelease);
  if (source.includes("AB_AV1_VMAF_CUDA_FFMPEG") || edits.some(([before]) => source.split(before).length !== 2)) {
    throw new Error(`${flowName}: GPU VMAF search cannot be applied safely`);
  }
  return edits.reduce((updated, [before, after]) => updated.replace(before, () => after), source);
}

function hasGpuVmafQualitySearch(flow) {
  return flow.flowPlugins.some(plugin => plugin.id === "adaptiveVmafCq97"
    && isInstalled(String(plugin.inputsDB?.code || ""), currentRelease));
}

module.exports = { gpuVmafSearchMarker, gpuVmafEditsFor, useGpuVmafForQualitySearch, hasGpuVmafQualitySearch };
