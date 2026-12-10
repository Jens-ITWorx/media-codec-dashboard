// media-fidelity-empty-subtitle-guard-2026.39
// -abort_on empty_output_stream also stops an encode when a copied subtitle
// track carries no packet at all (an empty second ASS track, for example).
// Between 15 and 17 November 2026 that failed 86 otherwise good NVENC encodes.
// Like attachments, subtitle streams now drop the empty-stream stop; the
// frame-aligned final comparison and duration ratio still reject an output
// without video. The hook sits right before the attachment guard, so it runs
// after the guard has set the variable and before the adaptive analysis.
const emptySubtitleGuardMarker = "media-fidelity-empty-subtitle-guard-2026.39";
const attachmentGuardMarkerLine = "// media-fidelity-attachment-guard-2026.28";
const retryMarkerLine = /^\/\/ media-fidelity-quality-retry-[^\r\n]+$/m;

const hook = `// ${emptySubtitleGuardMarker}
const adaptiveBeforeSubtitleGuard = module.exports;
module.exports = async (args) => {
  const streams = args.inputFileObj && args.inputFileObj.ffProbeData && Array.isArray(args.inputFileObj.ffProbeData.streams)
    ? args.inputFileObj.ffProbeData.streams : [];
  if (args.variables.user.media_fidelity_empty_output_guard && streams.some(stream => stream && stream.codec_type === 'subtitle')) {
    args.variables.user.media_fidelity_empty_output_guard = '';
    args.jobLog('Bron bevat ondertitelsporen (die leeg kunnen zijn); de lege-stream-stop vervalt, de frame-uitgelijnde eindcontrole blijft gelden.');
  }
  return adaptiveBeforeSubtitleGuard(args);
};`;

function allowEmptySubtitleStreams(code, flowName) {
  const source = String(code || "").replace(/\r\n/g, "\n");
  const count = source.split(emptySubtitleGuardMarker).length - 1;
  if (count > 1) throw new Error(`${flowName}: multiple empty-subtitle guards`);
  if (count === 1) {
    const at = source.indexOf(`// ${emptySubtitleGuardMarker}`);
    if (at === -1 || source.slice(at, at + hook.length) !== hook) throw new Error(`${flowName}: installed empty-subtitle guard does not match this release`);
    const rest = source.slice(at + hook.length).replace(/^\n/, "");
    if (source.includes(attachmentGuardMarkerLine) && !rest.startsWith(attachmentGuardMarkerLine)) {
      throw new Error(`${flowName}: empty-subtitle guard is not directly before the attachment guard`);
    }
    return source;
  }
  if (source.includes("adaptiveBeforeSubtitleGuard")) throw new Error(`${flowName}: empty-subtitle guard is malformed`);
  const guardAt = source.indexOf(attachmentGuardMarkerLine);
  const retry = source.match(retryMarkerLine);
  const insertAt = guardAt !== -1 ? guardAt : (retry ? retry.index : source.trimEnd().length);
  const before = source.slice(0, insertAt).trimEnd();
  const after = source.slice(insertAt);
  return after ? `${before}\n${hook}\n${after}` : `${before}\n${hook}`;
}

function hasEmptySubtitleGuard(flow) {
  return flow.flowPlugins.some(plugin => plugin.id === "adaptiveVmafCq97" && (() => {
    try {
      const code = String(plugin.inputsDB?.code || "").replace(/\r\n/g, "\n");
      return code.includes(emptySubtitleGuardMarker) && allowEmptySubtitleStreams(code, "check") === code
        && code.indexOf(`// ${emptySubtitleGuardMarker}`) < code.indexOf(attachmentGuardMarkerLine);
    } catch { return false; }
  })());
}

module.exports = { emptySubtitleGuardMarker, allowEmptySubtitleStreams, hasEmptySubtitleGuard };
