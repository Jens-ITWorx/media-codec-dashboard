module.exports = async (args) => {
  const { spawn } = require('child_process');
  const fs = require('fs');
  const path = require('path');

  const AB_AV1 = '/app/configs/vmaf-tools/ab-av1-mfc-0.11.7.1';
  const FFMPEG_BIN = '/app/configs/vmaf-tools/ffmpeg-n8.1-latest-linux64-gpl-8.1/bin';
  const FFPROBE = path.join(FFMPEG_BIN, 'ffprobe');
  const CACHE_DIR = '/app/configs/vmaf-tools/cache-quality-search-2026.22';
  const MIN_VMAF = 95; // media-fidelity-balanced-quality-2026.16
  const MIN_XPSNR = 41;
  const MIN_CQ = 18; // media-fidelity-quality-search-2026.22
  const MAX_CQ = 42;
  const MAX_ENCODED_PERCENT = 100; // media-fidelity-positive-savings-search-2026.21
  const MIN_SAMPLES = 5;
  const SAMPLE_DURATION = '8s';
  const TIMEOUT_MS = 90 * 60 * 1000; // media-fidelity-analysis-budget-2026.15
  const PROBE_TIMEOUT_MS = 2 * 60 * 1000;

  const finish = (outputNumber) => ({
    outputFileObj: args.inputFileObj,
    outputNumber,
    variables: args.variables,
  });

  const setUserVariable = (name, value) => {
    args.variables.user[name] = String(value);
  };

  const runJson = (command, commandArgs, timeoutMs) => new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      env: { ...process.env, PATH: `${FFMPEG_BIN}:${process.env.PATH || ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-12000); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`${path.basename(command)} stopte met code ${code}${signal ? ` (${signal})` : ''}: ${stderr}`));
        return;
      }
      try { resolve(JSON.parse(stdout)); } catch (error) {
        reject(new Error(`Ongeldige JSON van ${path.basename(command)}: ${error.message}`));
      }
    });
  });

  const safeColorValue = (value, allowed, fallback = '') => {
    const normalized = String(value || '').toLowerCase();
    return allowed.includes(normalized) ? normalized : fallback;
  };

  try {
    const input = args.inputFileObj && args.inputFileObj._id;
    if (!input) throw new Error('Het invoerpad ontbreekt in args.inputFileObj._id');
    await fs.promises.access(AB_AV1, fs.constants.X_OK);
    await fs.promises.access(path.join(FFMPEG_BIN, 'ffmpeg'), fs.constants.X_OK);
    await fs.promises.access(FFPROBE, fs.constants.X_OK);

    const probe = await runJson(FFPROBE, [
      '-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_format', '-of', 'json', input,
    ], PROBE_TIMEOUT_MS);
    const frameProbe = await runJson(FFPROBE, [
      '-v', 'error', '-select_streams', 'v:0', '-read_intervals', '0%+#1',
      '-show_frames', '-show_entries', 'frame=side_data_list', '-of', 'json', input,
    ], PROBE_TIMEOUT_MS);

    const video = (probe.streams || []).find((stream) => (
      stream.codec_type === 'video'
      && !(stream.disposition && Number(stream.disposition.attached_pic) === 1)
    ));
    if (!video) throw new Error('Geen primaire videostream gevonden');

    const pixFmt = String(video.pix_fmt || '').toLowerCase();
    const profile = String(video.profile || '').toLowerCase();
    const bits = Number(video.bits_per_raw_sample || video.bits_per_sample || 0);
    const is10Bit = bits > 8 || pixFmt.includes('10') || pixFmt.includes('p010') || profile.includes('10');
    const searchPixFmt = is10Bit ? 'yuv420p10le' : 'yuv420p';
    const transfer = String(video.color_transfer || '').toLowerCase();
    const primaries = String(video.color_primaries || '').toLowerCase();
    const colorSpace = String(video.color_space || '').toLowerCase();
    const colorRange = String(video.color_range || '').toLowerCase();
    const isPq = transfer === 'smpte2084';
    const isHlg = transfer === 'arib-std-b67';
    const isHdr = isPq || isHlg;
    const normalizeSdrToBt709 = !isHdr && !pixFmt.startsWith('gbr') && colorSpace === 'gbr'; // media-fidelity-sdr-yuv-gbr-normalization-2026.12

    const metadataText = `${JSON.stringify(probe)} ${JSON.stringify(frameProbe)} ${input}`.toLowerCase();
    const hasDolbyVision = /dolby[ ._-]?vision|\bdovi\b|\bdvhe\b|\bdvh1\b/.test(metadataText);
    const hasHdr10Plus = /hdr10\+|smpte[ ._-]?2094|hdr dynamic metadata/.test(metadataText);
    const hasMastering = /mastering display metadata/.test(metadataText);
    const sourceContentLightValues = [...metadataText.matchAll(/"(?:max_content|max_average|maxcll|maxfall)"\s*:\s*"?(\d+(?:\.\d+)?)/g)]
      .map((match) => Number(match[1]));
    const hasContentLight = sourceContentLightValues.some((value) => Number.isFinite(value) && value > 0); // media-fidelity-meaningful-content-light-2026.12
    const sourceHdrType = hasDolbyVision
      ? 'dolby_vision'
      : (hasHdr10Plus ? 'hdr10_plus' : (isPq ? 'hdr10' : (isHlg ? 'hlg' : 'sdr')));
    // media-fidelity-bluray-hdr10-base-2026.19
    // Profile 7 Blu-ray uses compatibility ID 6. Require the same record's base-layer flag.
    const bluRayHdr10Base = [...metadataText.matchAll(/\{[^{}]*\}/g)].some(([record]) => {
      try {
        const dv = JSON.parse(record);
        return dv.dv_profile === 7 && dv.dv_bl_signal_compatibility_id === 6 && dv.bl_present_flag === 1;
      } catch { return false; }
    });
    // media-fidelity-hdr10-playback-2026.20
    const playbackDoviRecords = [...metadataText.matchAll(/\{[^{}]*\}/g)].flatMap(([record]) => {
      try {
        const dv = JSON.parse(record);
        return Object.hasOwn(dv, 'dv_profile') ? [dv] : [];
      } catch { return []; }
    });
    const playbackDoviIdentities = new Set(playbackDoviRecords.map(dv => JSON.stringify([dv.dv_profile, dv.dv_bl_signal_compatibility_id, dv.bl_present_flag, dv.el_present_flag])));
    const dolbyVisionHasHdr10Base = playbackDoviRecords.length > 0 && playbackDoviIdentities.size === 1 && playbackDoviRecords.every(dv =>
      dv.bl_present_flag === 1 && ((dv.dv_profile === 7 && dv.dv_bl_signal_compatibility_id === 6 && dv.el_present_flag === 1)
        || (dv.dv_profile === 8 && dv.dv_bl_signal_compatibility_id === 1 && dv.el_present_flag === 0)));
    const dynamicHdrToHdr10 = isPq && primaries === 'bt2020'
      && (hasDolbyVision ? dolbyVisionHasHdr10Base : hasHdr10Plus);
    const hdrType = dynamicHdrToHdr10 ? 'hdr10' : sourceHdrType; // media-fidelity-hdr10-fallback-2026.10

    setUserVariable('adaptive_source_hdr_type', sourceHdrType);
    setUserVariable('adaptive_hdr_type', hdrType);
    setUserVariable('adaptive_hdr_fallback', dynamicHdrToHdr10 ? 'dynamic-to-hdr10' : 'none');
    setUserVariable('adaptive_policy_version', dynamicHdrToHdr10
      ? 'adaptive-av1-hdr10-fallback-v2'
      : ((hasDolbyVision || hasHdr10Plus) ? 'adaptive-av1-hdr10-protection-v2' : 'adaptive-av1-v2'));
    setUserVariable('adaptive_source_bit_depth', is10Bit ? 10 : 8);
    setUserVariable('adaptive_source_transfer', transfer);
    setUserVariable('adaptive_source_primaries', primaries);
    setUserVariable('adaptive_source_colorspace', colorSpace);
    setUserVariable('adaptive_source_range', colorRange);
    setUserVariable('adaptive_source_mastering', hasMastering);
    setUserVariable('adaptive_source_content_light', hasContentLight);

    if ((hasDolbyVision || hasHdr10Plus) && !dynamicHdrToHdr10) {
      setUserVariable('adaptive_vmaf_status', 'protected_dynamic_hdr');
      setUserVariable('adaptive_quality_metric', 'none');
      setUserVariable('adaptive_video_args', '');
      args.jobLog(`${sourceHdrType === 'dolby_vision' ? 'Dolby Vision' : 'HDR10+'} heeft geen verifieerbare PQ/BT.2020 HDR10-basislaag. Het origineel blijft daarom behouden.`);
      return finish(2);
    }
    if (dynamicHdrToHdr10) {
      args.jobLog(`${sourceHdrType === 'dolby_vision' ? 'Dolby Vision' : 'HDR10+'} wordt volgens beleid teruggebracht naar de HDR10-basislaag; XPSNR en de grootte-eis blijven verplicht.`);
    }

    if (!isHdr && primaries === 'bt2020') {
      setUserVariable('adaptive_vmaf_status', 'ambiguous_hdr');
      setUserVariable('adaptive_quality_metric', 'none');
      setUserVariable('adaptive_video_args', '');
      args.jobLog('BT.2020 zonder herkenbare PQ- of HLG-transferfunctie gedetecteerd. Om foutieve kleurconversie te voorkomen blijft het origineel behouden.');
      return finish(2);
    }

    const outputArgs = [];
    if (is10Bit) outputArgs.push('-pix_fmt p010le');
    if (normalizeSdrToBt709) {
      outputArgs.push('-color_range tv', '-color_primaries bt709', '-color_trc bt709', '-colorspace bt709');
      args.jobLog('Tegenstrijdige SDR-kleurmetadata (YUV met GBR-matrix) wordt veilig genormaliseerd naar BT.709.');
    }
    if (isHdr) {
      const safeRange = safeColorValue(colorRange, ['tv', 'pc'], 'tv');
      const safePrimaries = safeColorValue(primaries, ['bt2020'], 'bt2020');
      const safeTransfer = safeColorValue(transfer, ['smpte2084', 'arib-std-b67']);
      const safeSpace = safeColorValue(colorSpace, ['bt2020nc', 'bt2020c'], 'bt2020nc');
      outputArgs.push(
        `-color_range ${safeRange}`,
        `-color_primaries ${safePrimaries}`,
        `-color_trc ${safeTransfer}`,
        `-colorspace ${safeSpace}`,
      );
    }
    if (dynamicHdrToHdr10 && hasDolbyVision) {
      outputArgs.push('-bsf:v dovi_rpu=strip=1');
      setUserVariable('adaptive_dolby_vision_removed', 'true');
    } else setUserVariable('adaptive_dolby_vision_removed', 'false');
    setUserVariable('adaptive_video_args', outputArgs.join(' '));

    const metric = isHdr ? 'xpsnr' : 'vmaf';
    const minScore = isHdr ? MIN_XPSNR : MIN_VMAF;
const VMAF_SAMPLE_MARGIN = 1;
const XPSNR_SAMPLE_MARGIN = 0.5;
const sampleTarget = minScore + (isHdr ? XPSNR_SAMPLE_MARGIN : VMAF_SAMPLE_MARGIN); // media-fidelity-final-quality-margin-2026.24
    setUserVariable('adaptive_quality_metric', metric);

    const tempDir = path.join(args.workDir, 'adaptive-vmaf-cq');
    await fs.promises.mkdir(tempDir, { recursive: true });
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const cliArgs = [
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
    ];
    if (isHdr) cliArgs.push('--xpsnr-pix-format', 'yuv420p10le');
    if (normalizeSdrToBt709) {
      cliArgs.push('--enc', 'color_range=tv', '--enc', 'color_primaries=bt709', '--enc', 'color_trc=bt709', '--enc', 'colorspace=bt709');
    }

    // media-fidelity-comparison-calibration-2026.14
    // Match the independent final check: native frame rate, no scaling, explicit VMAF model.
    cliArgs.push('--vmaf-fps', '0', '--xpsnr-fps', '0', '--vmaf-scale', 'none',
      '--vmaf', 'model=version=vmaf_v0.6.1', '--vmaf', 'n_threads=2');
    args.jobLog(`Adaptieve AV1-analyse: ${metric.toUpperCase()} >= ${minScore}, CQ ${MIN_CQ}-${MAX_CQ}, ${MIN_SAMPLES} x ${SAMPLE_DURATION}, ${searchPixFmt}, ${hdrType}`);
    const result = await new Promise((resolve, reject) => {
      const child = spawn(AB_AV1, cliArgs, {
        env: { ...process.env, PATH: `${FFMPEG_BIN}:${process.env.PATH || ''}`, XDG_CACHE_HOME: CACHE_DIR },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderrTail = '';
      let adaptiveEvidenceLines = ''; // media-fidelity-adaptive-evidence-2026.09
      let settled = false;
      let analysisTimedOut = false;
      const stopTimer = setTimeout(() => {
        analysisTimedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 5000).unref();
      }, TIMEOUT_MS);
      child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
      child.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        const adaptiveObservationLines = text.split(/\r?\n/)
          .filter((line) => /\bcrf\s+\d+(?:\.\d+)?\s+(?:VMAF|XPSNR)\s+[\d.]+\s+predicted video stream size/i.test(line));
        if (adaptiveObservationLines.length > 0) {
          adaptiveEvidenceLines = `${adaptiveEvidenceLines}${adaptiveObservationLines.join("\n")}\n`.slice(-131072);
        }
        stderrTail = `${stderrTail}${text}`.slice(-16000);
        for (const line of text.split(/\r?\n/)) {
          if (/sample \d+\/\d+.*(?:VMAF|XPSNR)|crf \d+(?:\.\d+)? (?:VMAF|XPSNR)|Failed to find/i.test(line)) args.jobLog(line.slice(-500));
        }
      });
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(stopTimer);
        reject(error);
      });
      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(stopTimer);
        const messages = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
          .map((line) => { try { return JSON.parse(line); } catch (_) { return null; } }).filter(Boolean);
        const done = messages.find((message) => message.type === 'crf-search-done');
        const searchError = messages.find((message) => message.type === 'crf-search-error');
        if (code === 0 && done) return resolve({ status: 'success', done, evidenceLines: adaptiveEvidenceLines || stderrTail });
        if (searchError) return resolve({ status: 'unsuitable', searchError, messages, evidenceLines: adaptiveEvidenceLines || stderrTail });
        reject(new Error(analysisTimedOut ? 'Adaptieve kwaliteitsanalyse overschreed de limiet van 90 minuten; bronbestand behouden.' : `ab-av1 stopte met code ${code}${signal ? ` (${signal})` : ''}: ${stderrTail.slice(-3000)}`));
      });
    });

    if (result.status === 'unsuitable') {
      const observations = [...String(result.evidenceLines || '').matchAll(/\bcrf\s+(\d+(?:\.\d+)?)\s+(VMAF|XPSNR)\s+([\d.]+)\s+predicted video stream size[^\r\n]*?\(([\d.]+)%\)/gi)]
        .map((match) => ({ cq: Number(match[1]), score: Number(match[3]), predictedSourcePercent: Number(match[4]) }));
      setUserVariable('adaptive_quality_evidence', JSON.stringify({
        provenance: 'tdarr-flow', quality: observations.length > 0 ? 'exact' : 'partial', metric,
        threshold: minScore, cqMin: MIN_CQ, cqMax: MAX_CQ, maximumSourcePercent: MAX_ENCODED_PERCENT,
        sampleCount: MIN_SAMPLES, sampleDurationSeconds: Number.parseFloat(SAMPLE_DURATION), observations,
      }));
      setUserVariable('adaptive_vmaf_status', 'unsuitable');
      setUserVariable('adaptive_vmaf_reason', result.searchError.message || 'Geen geschikte CQ gevonden');
      args.jobLog(`Geen AV1-CQ voldoet tegelijk aan ${metric.toUpperCase()} >= ${minScore} en maximaal ${MAX_ENCODED_PERCENT}% van de bronvideostroom. Bestand blijft ongewijzigd.`);
      return finish(2);
    }

    const selected = result.done;
    const selectedCq = Math.round(Number(selected.crf));
    const selectedScore = Number(isHdr ? selected.xpsnr : selected.vmaf);
    if (!Number.isFinite(selectedCq) || selectedCq < MIN_CQ || selectedCq > MAX_CQ) throw new Error(`Ongeldige CQ ontvangen van ab-av1: ${selected.crf}`);
    if (!Number.isFinite(selectedScore)) throw new Error(`Ongeldige ${metric.toUpperCase()}-score ontvangen van ab-av1`);
    setUserVariable('qual', selectedCq);
    setUserVariable('adaptive_vmaf_status', 'success');
    setUserVariable(isHdr ? 'adaptive_xpsnr' : 'adaptive_vmaf', selectedScore.toFixed(3));
    setUserVariable('adaptive_predicted_percent', Number(selected.predicted_encode_percent).toFixed(2));
    setUserVariable('adaptive_predicted_size', selected.predicted_encode_size);
    setUserVariable('adaptive_pix_fmt', searchPixFmt);
    const adaptive_success_evidence = [...String(result.evidenceLines || '').matchAll(/\bcrf\s+(\d+(?:\.\d+)?)\s+(VMAF|XPSNR)\s+([\d.]+)\s+predicted video stream size[^\r\n]*?\(([\d.]+)%\)/gi)]
      .map((match) => ({ cq: Number(match[1]), score: Number(match[3]), predictedSourcePercent: Number(match[4]) }));
    setUserVariable('adaptive_quality_evidence', JSON.stringify({
      provenance: 'tdarr-flow', quality: adaptive_success_evidence.length > 0 ? 'exact' : 'partial', metric,
      threshold: minScore, cqMin: MIN_CQ, cqMax: MAX_CQ, maximumSourcePercent: MAX_ENCODED_PERCENT,
      sampleCount: MIN_SAMPLES, sampleDurationSeconds: Number.parseFloat(SAMPLE_DURATION), observations: adaptive_success_evidence,
    }));
    args.jobLog(`Adaptieve keuze: CQ${selectedCq}, ${metric.toUpperCase()} ${selectedScore.toFixed(2)}, voorspelde videostroom ${Number(selected.predicted_encode_percent).toFixed(1)}% van de bron.`);
    return finish(1);
  } catch (error) {
    const message = error && error.stack ? error.stack : String(error);
    setUserVariable('adaptive_vmaf_status', 'error');
    setUserVariable('adaptive_vmaf_reason', message.slice(-2000));
    args.jobLog(`Adaptieve kwaliteitsanalyse mislukt: ${message}`);
    return finish(4);
  }
};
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
