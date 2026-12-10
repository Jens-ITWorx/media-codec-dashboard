// media-fidelity-attachment-guard-2026.28
// Appended to the adaptive plugin, before the quality retry hook. Attachment
// streams (fonts for styled subtitles) never carry packets, so
// -abort_on empty_output_stream stops every such encode after the last frame.
// Only for sources with attachments the guard is left out; the final
// frame-aligned sample comparison and duration ratio still reject an output
// without video. Without probe data the guard stays on.
const adaptiveBeforeAttachmentGuard = module.exports;
module.exports = async (args) => {
  const streams = args.inputFileObj && args.inputFileObj.ffProbeData && Array.isArray(args.inputFileObj.ffProbeData.streams)
    ? args.inputFileObj.ffProbeData.streams : [];
  const hasAttachments = streams.some(stream => stream && stream.codec_type === 'attachment');
  args.variables.user.media_fidelity_empty_output_guard = hasAttachments ? '' : '-abort_on empty_output_stream';
  if (hasAttachments) args.jobLog('Bron bevat bijlagen (zoals lettertypes); de lege-stream-stop vervalt, de frame-uitgelijnde eindcontrole blijft gelden.');
  return adaptiveBeforeAttachmentGuard(args);
};
