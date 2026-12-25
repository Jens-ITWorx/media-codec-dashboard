// local-flow-opt-20261128
const adaptiveBeforeLocalOpt = module.exports;
module.exports = async (args) => {
  const { spawnSync } = require('child_process');
  const user = (args.variables && args.variables.user) || ((args.variables = args.variables || {}).user = {});
  const finish = (outputNumber) => ({ outputFileObj: args.inputFileObj, outputNumber, variables: args.variables });

  // Opt 1: Fast NVENC/CUDA preflight on GPU workers so driver/GPU outages never poison Media Fidelity retry locks
  if (String(args.workerType || '').toLowerCase() === 'transcodegpu') {
    const ffmpegBin = args.ffmpegPath || 'tdarr-ffmpeg';
    const pre = spawnSync(ffmpegBin, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.05',
      '-c:v', 'av1_nvenc', '-f', 'null', '-'
    ], { encoding: 'utf8', timeout: 15000 });
    const errText = `${pre.stderr || ''} ${pre.stdout || ''}`;
    if (pre.status !== 0 && /cannot load libcuda|could not dynamically load cuda|no device available|hardware device setup failed|nvenc/i.test(errText)) {
      user.media_fidelity_skip_webhook = 'true';
      user.media_fidelity_failure_code = 'gpu-infra-unavailable';
      user.media_fidelity_failure_stage = 'GPU/NVENC preflight';
      user.media_fidelity_failure_detail = errText.trim().split(/\r?\n/).slice(0, 3).join(' | ') || 'av1_nvenc preflight failed';
      user.media_fidelity_failure_retryable = 'true';
      args.jobLog(`GPU/NVENC preflight mislukt (infrastructuurfout, Media Fidelity webhook overgeslagen): ${user.media_fidelity_failure_detail}`);
      return finish(4);
    }
  }

  // Opt 2: Automatically strip embedded image/cover-art video streams (png/bmp/mjpeg/etc.) before NVENC/SVT-AV1
  const ffStreams = args.variables && args.variables.ffmpegCommand && Array.isArray(args.variables.ffmpegCommand.streams)
    ? args.variables.ffmpegCommand.streams
    : null;
  if (ffStreams) {
    const imageCodecs = new Set(['mjpeg', 'png', 'bmp', 'gif', 'webp', 'tiff']);
    const removed = [];
    for (const s of ffStreams) {
      if (s && s.codec_type === 'video' && !s.removed) {
        const isAttached = s.disposition && Number(s.disposition.attached_pic) === 1;
        const codecName = String(s.codec_name || '').toLowerCase();
        if (isAttached || imageCodecs.has(codecName)) {
          s.removed = true;
          removed.push(`#${s.index}(${codecName || 'attached_pic'})`);
        }
      }
    }
    if (removed.length > 0) {
      args.jobLog(`Embedded afbeeldingsstreams automatisch verwijderd vóór AV1-encode: ${removed.join(', ')}`);
    }

    // Opt 3: Automatically drop unsupported/unknown subtitle streams (codec 'none'/'unknown'/empty) before Matroska muxing
    const removedSubs = [];
    for (const s of ffStreams) {
      if (s && s.codec_type === 'subtitle' && !s.removed) {
        const codecName = String(s.codec_name || '').trim().toLowerCase();
        if (!codecName || codecName === 'none' || codecName === 'unknown') {
          s.removed = true;
          removedSubs.push(`#${s.index}(${codecName || 'empty'})`);
        }
      }
    }
    if (removedSubs.length > 0) {
      args.jobLog(`Niet-ondersteunde ondertitelstreams automatisch verwijderd vóór AV1-encode: ${removedSubs.join(', ')}`);
    }

    // Opt 4: Automatically drop data/unknown streams (e.g. MP4 tmcd timecode tracks) unsupported by Matroska muxing
    const removedData = [];
    for (const s of ffStreams) {
      if (s && !s.removed) {
        const codecType = String(s.codec_type || '').trim().toLowerCase();
        if (codecType === 'data' || codecType === 'unknown') {
          s.removed = true;
          removedData.push(`#${s.index}(${codecType}/${s.codec_name || s.codec_tag_string || 'unknown'})`);
        }
      }
    }
    if (removedData.length > 0) {
      args.jobLog(`Niet-ondersteunde data-streams automatisch verwijderd vóór Matroska-muxing: ${removedData.join(', ')}`);
    }
  }

  return adaptiveBeforeLocalOpt(args);
};
