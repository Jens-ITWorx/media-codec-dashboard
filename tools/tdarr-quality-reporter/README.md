# Tdarr quality result handoff

The Media Fidelity reporter is a Tdarr Flow plugin plus installer. It measures every encode against its source (VMAF for SDR, XPSNR for HDR), validates HDR metadata, audio, subtitles and the container, and reports the outcome to the dashboard. Only a passing report may lead to `Replace Original`; any reporter error routes the Flow to `Fail Flow`.

The webhook contract is `POST /api/webhooks/tdarr-quality` with a signed request (timestamp, nonce and an HMAC of the shared secret; the secret itself is not sent); updates are idempotent per `externalRunId`. The sections below record the behaviour of each Flow version, newest first, and include the full payload and installation details.

## Changelog

### 2026-12-24 - Stricter end check, and a failed replacement is reported (2026.41)

- **Video end.** The samples stop at about 90% of the running time and audio alone keeps the container duration intact, so a picture that ended early could pass. The last video timestamps of source and output are now compared (ffprobe, packets only, about a second per file). An output that ends more than 2 seconds before its source counts as a failed container check and the original stays. A source whose own picture ends early is compared at that point.
- **Identical samples.** Identical frames have an infinite XPSNR, stored as 100. One black sample lifted the mean by more than 10 dB. Such samples no longer count when at least one other sample shows a difference. Targets are unchanged.
- **Failed replacement.** `Replace Original File` had no error edge. A full disk ended the job without a report and left the approved run open in the dashboard. Its error edge now leads to the failure reporter, which reports `replacement-failed` (retryable) for an approved output.
- **Reports outlast a release.** A report is retried up to eight times over almost three minutes (was three times in three seconds), and the status line is enough: a response that is cut off afterwards no longer hangs the job.
- **Frame-rate mode.** The installer accepts `-fps_mode:v vfr` next to `passthrough` and leaves the installed one in place; `cfr`, `-r` and `-vsync` stay refused.
- **Local changes of 2026-11-28.** The live main flow was extended outside this repository. Those changes now live here, so an upgrade keeps them: interlaced sources that decode at half the reported field rate, a wider read window per sample (25 s), subtitle streams without a known codec, `ffmpeg-encode-failed` and `source-corrupt` instead of the generic flow failure, and no failure report when the GPU is absent. A probe that times out no longer marks a source as corrupt. The block after the retry hook (GPU preflight; cover art, unknown subtitles and data streams dropped before the encode) is left as installed.
- **Signature only.** Reporters and the retry hook no longer send the shared secret next to the signature.

### 2026-10-26 - No CPU fallback after an SVT-AV1 pass error (2026.33)

Two SVT-AV1 passes hit corrupt H.264 data in the source (`Invalid data found when processing input` about two minutes in). `-xerror` stopped the encode correctly, but the Flow's `Execute` error edge then ran the existing "Fallback to CPU" route, which appended the old preset-10 CPU arguments to the same command and failed again. 2026.33 sets `fallbackToCPUEncoding` to `false` for an SVT-AV1 pass, so its encode error goes straight to the failure report. Other jobs keep the existing fallback. The installer upgrades installed 2026.31 and 2026.32 nodes in place.

### 2026-10-25 - SVT-AV1 pass searches from CRF 1 (2026.32)

The first live SVT-AV1 passes (Blu-ray remuxes, NVENC 102-111%) were kept because at CRF 10, the 2026.31 floor, they reached only VMAF 94.2-95.8 while using 32-43% of the source. 2026.32 searches CRF 1-55. The installer upgrades an installed 2026.31 node in place (marker and floor only); the retry hook moves to `media-fidelity-quality-retry-2026.32` and accepts a pass quality of 1-55. Targets and gates are unchanged.

### 2026-10-24 - Second passes for deliberately kept sources (2026.31)

Sources kept as `quality-size-tradeoff` (no NVENC setting reached the quality target below the source size) can get one dashboard-planned second pass per source generation. The pass is announced through the signed `retry-plan` response (`mode`), runs outside the CQ retry chain and is re-confirmed before encoding.

- `gpu-measure`: the NVENC search runs without the size cap (`--max-encoded-percent 1000`) and only records the size the target needs. It never encodes above 100%; a result at or below 100% encodes as usual.
- `svt-av1`: the search and the encode use SVT-AV1 preset 6 on four threads (`--svt lp=4`, `-svtav1-params lp=4`), CRF 10-55 in steps of 1, 10-bit as `yuv420p10le`. The encode runs through its own nodes (`mediaFidelityEncoderPassCheck`, `mediaFidelitySvtEncoder`, `mediaFidelitySvtArguments`) with `-xerror`, `-fps_mode:v passthrough` and the attachment-aware empty-stream guard, then joins the shared container, validation, quality and size steps.

SDR only; a pass refuses HDR. Quality targets, sample margins, the final frame-aligned check and the size gate are unchanged. Evidence of a pass carries `encoderPass` and `encoder`; a kept result gets its own preservation run id. The retry hook moved to `media-fidelity-quality-retry-2026.31`; the 2026.23 hook is kept as a fixture so the installer replaces it. A trial on the live library: Zorro S02E09 needed 112% with NVENC and 74% with SVT-AV1 preset 6 at VMAF 96; S03E16 needed 178% and 115%.

### 2026-10-24 - One-frame offset search for low samples (2026.30)

Four Zorro episodes failed with one or two very low samples next to normal ones (S02E13: 96.6, 95.7, 96.3, 67.3, 43.7). A read-only packet scan of the full sources found exactly one timestamp jump in each (0.054 to 0.061 s instead of 0.040 s, at 68 to 78% of the duration, and at 4% and 71% for S03E09); a completed episode without such a jump scored normally on all samples. After the jump the output frame ticks sit one tick off the source, so the samples after it compare neighbouring frames. A sample below the quality target is now measured again with the output window one frame earlier and one frame later; the best of the three counts. Each run must still decode exactly contiguous frames on both sides, and a shifted run that fails that check is ignored. A correctly aligned sample above target is measured once, as before. Quality thresholds are unchanged: a genuinely poor encode scores low at every offset. The job log line now includes `offsets=[...]` (-1, 0 or 1 per sample).

### 2026-10-24 - Frame alignment on the stream base rate (2026.29)

The final comparison aligned frames only when `avg_frame_rate` matched exactly. MP4 derives that average from frame count and duration, so a perfectly constant 25 fps source (Zorro S02E09: every frame step 0.0400 s, `r_frame_rate` 25/1, `avg_frame_rate` 11264000/450567) was rejected with "Frame alignment requires matching constant frame rates". The comparison now uses `r_frame_rate`, which must match the output exactly; both averages may drift at most 0.1% from it. Every sample must still decode exactly contiguous frame ticks on both sides, so a source with duplicated or missing timestamps (Gone in Sixty Seconds: 482 instead of 480 frames per sample) is still rejected. Quality thresholds are unchanged. An end-to-end check on the real Zorro source with a 60-second test encode gave 200/200 contiguous frames per sample on both sides.

### 2026-10-24 - Empty-output stop not applied to sources with attachment streams

Attachment streams (fonts for ASS subtitles, typical for anime remuxes) never carry packets, so `-abort_on empty_output_stream` stopped every such encode after the last frame with exit code 234. The installer now appends [`attachment-guard-hook.js`](./attachment-guard-hook.js) (marker `media-fidelity-attachment-guard-2026.28`) to the adaptive node, before the quality retry hook. On every run it sets `media_fidelity_empty_output_guard` from Tdarr's own probe data: `-abort_on empty_output_stream` for every source without attachments (also when probe data is missing), empty for a source with attachments. The NVENC argument node uses that variable instead of the literal flag; `-xerror` stays unconditional. An output without video is still rejected by the final frame-aligned five-sample comparison and the duration-ratio check. `isReady` and the dashboard's flow identity accept the variable only together with the guard marker, never both forms at once.

### 2026-10-24 - A Sonarr/Radarr notify failure no longer fails a finished conversion

"Notify TV (Sonarr)" and "Notify Movies (Radarr)" run after the replacement is verified and confirmed. Until now a notify error (Sonarr unreachable, or an HTTP 500 while Sonarr could not open its database) turned that finished conversion into a Tdarr "Transcode error". The installer now adds [`library-notify-fallback.js`](./library-notify-fallback.js) as node `mediaFidelityLibraryNotifyFallback` and connects the `err1` edge of every `notifyRadarrOrSonarr` node to it. The node logs the notify failure and ends the job successfully; it has no outgoing edges. `isReady` requires exactly that wiring whenever a Flow contains a notify node. Quality, HDR, stream and replacement gates are unchanged. The dashboard closes the handoff through "Later geslaagd" once Sonarr/Radarr knows the new file.

### 2026-10-11 - Encode failure handling and independent Flow identity

The installer now requires `-xerror -abort_on empty_output_stream` on the adaptive NVENC command. A packet error stops the encode immediately; a non-empty audio/subtitle output with zero video frames is rejected. Final HDR, stream, quality and source-preservation gates remain mandatory. Existing Flows are unchanged until the guarded installer is explicitly applied to paused, idle workers.

`node inspect-flow-contract.js --url=http://tdarr:8265` reads the two managed Flow documents and returns canonical SHA-256 fingerprints, enabled-node/code fingerprints and compatibility with this installer. It never performs a Flow write. Record these identities separately from the dashboard image/revision: a dashboard deployment does not install a Flow. Canonical hashing sorts object keys and retains array order.

Run the real, small CPU media check with explicit binaries:

```text
node tools/tdarr-quality-reporter/encode-streams.integration.js /path/ffmpeg /path/ffprobe
```

The binaries need libx265 and libaom-av1. The script uses a fresh operating-system temp folder and no library media. It generates six 10-bit PQ/BT.2020 HEVC frames with mastering-display/content-light metadata, audio and subtitles; transcodes to AV1 with the current Dolby Vision bitstreamfilter; counts and decodes all six output frames; verifies static HDR metadata and stream preservation. A separate case deliberately drops all video frames while retaining audio/subtitles: baseline FFmpeg exits successfully, while the new command rejects it. Evidence media remains in the printed temp directory. This explicit integration check is separate from the dependency-free unit suite.

Read-only investigation on 2026-10-11 confirms that both installed Flows still inject `dovi_rpu=strip=1`. The latest affected job (2026-10-07) reported bitstreamfilter errors and `video:0KiB`/`frame=0`; the final validator rejected replacement. Analysis uses FFmpeg 8.1, but the actual worker encoder is `tdarr-ffmpeg` 7.1.4-Jellyfin. Both builds support AV1 in this filter; a plain CPU AV1 fixture does not reproduce the NVENC/Dolby Vision failure. Do not claim the new fail-fast guard fixes that root cause. A bounded NVENC/DV reproduction with an approved fixture and exact production binaries is still required before altering metadata removal or declaring the affected title repaired. The filter is retained, including its output-metadata validation. [FFmpeg's implementation](https://github.com/FFmpeg/FFmpeg/blob/master/libavcodec/bsf/dovi_rpu.c) has separate HEVC and AV1 paths; codec support alone is not a successful encode proof.

### 2026-09-08 - Balanced quality targets

Adaptive and final checks use VMAF 95 (SDR) / XPSNR 41 (HDR), version .16. These operator-approved targets favor storage savings with good perceived quality. Remuxes use the same native-resolution and stream-preserving path. Install only with paused, idle workers and the matching dashboard. Historical evidence retains original thresholds.


The current contract independently compares five eight-second samples from the final encoded file with the source (VMAF for SDR, XPSNR for HDR), using matching timestamps, two filter threads and a ten-minute timeout per sample. This remains sampled evidence.

The .14 calibration uses source-first XPSNR and distorted-first VMAF, as required by the respective filters. Adaptive and final comparisons use native frame rates, no metric scaling, matching pixel depth and explicit VMAF v0.6.1. This avoids ab-av1's automatic 4K-model and 25/60-fps defaults differing from final verification. See the [FFmpeg XPSNR specification](https://ffmpeg.org/ffmpeg-filters.html#xpsnr) and [ab-av1 0.11.7 VMAF implementation](https://github.com/alexheretic/ab-av1/blob/v0.11.7/src/command/args/vmaf.rs). The thresholds remain VMAF 97 and XPSNR 42.

Successful quality approval is `processing`. The completion node directly after Replace Original verifies the resulting file size and updates the same run to `completed`. The installer requires all connected nodes paused with zero workers and checks maintenance before each write. Deploy the compatible API before installing the Flow.

The dashboard accepts idempotent quality lifecycle updates at:

```text
POST /api/webhooks/tdarr-quality
X-Media-Codec-Webhook-Secret: <the existing shared webhook secret>
Content-Type: application/json
```

The bundled [`report-quality.js`](./report-quality.js) custom Flow function is intended to run after AV1/HDR validation and before Tdarr replaces the original file. It independently probes source and output, compares audio and subtitle stream multisets, checks the Matroska container and duration, verifies AV1/HDR posture, records the adaptive VMAF/XPSNR result, and only returns its success output after the dashboard accepts the evidence. A failed comparison or stream check is recorded as a failed lifecycle result, never as a completed encode. Its error output must lead to `Fail Flow`, so the original remains untouched when validation or reporting fails.

Mount two root-readable configuration files inside the Tdarr container:

```text
/app/configs/vmaf-tools/media-fidelity-webhook-url
/app/configs/vmaf-tools/media-fidelity-webhook-secret
```

The URL file contains the full endpoint above. The secret file contains the existing dashboard webhook secret. Keep both at mode `0600`; never paste the secret into Flow JSON. The reporter derives a stable run ID from the source path and output file identity, so retrying the same result is idempotent. Every bundled reporter retries a temporary network failure, timeout, HTTP 408/425/429 or 5xx response up to eight times over almost three minutes. Permanent 4xx rejections fail immediately.

The dashboard's direct Tdarr preflight verifies this wiring by ID: every successful path must pass the existing HDR, health, duration and size checks before entering `reportMediaFidelityQuality`; reporter output `1` must be the only edge into `xG56Of7cp` (`Replace Original`), and output `4` must lead to `zf2We8yim` (`Fail Flow`). If a Flow is missing that fail-safe chain or still has a replacement bypass, Processing shows `Quality gate — Review` and server-side preview is blocked.

Adaptive output `2` (no worthwhile encode) must enter [`report-preserved.js`](./report-preserved.js) before `Set Original File`. Its output `1` may continue to `nlAVmhQV3`; output `4` must enter `zf2We8yim`. The reporter converts the adaptive status into `quality-size-tradeoff`, `dynamic-hdr-protected`, `ambiguous-hdr-metadata`, or a clearly marked historical fallback. This makes “not required” a reviewable end decision instead of an unexplained Tdarr skip.

The post-encode file-size comparison has the same preservation contract. Both out-of-range exits first pass through [`mark-output-size-preservation.js`](./mark-output-size-preservation.js), then report the measured full-output/source ratio and restore the original. They must never enter the container-conformance/remux branch: that branch would copy the original HEVC stream and subsequently misreport it as a failed AV1 encode. The dashboard preflight rejects that stale topology.

The adaptive node also persists every tested CQ/metric/size observation in `adaptive_quality_evidence`, with a bounded 128 KiB evidence limit. New preservation reports therefore contain both a human explanation and structured evidence instead of only the final stderr tail. `install-preservation-flow.js` adds this capture idempotently to both managed flows and verifies the versioned adaptive and reporter markers during preflight. A stale installed reporter deliberately blocks new dashboard queue submissions until the Flow is migrated.

Dynamic HDR follows an explicit HDR10-fallback policy. HDR10+ and Dolby Vision with `dv_bl_signal_compatibility_id=1`, or Blu-ray profile 7 / compatibility ID 6 with `bl_present_flag=1` in the same metadata record, continue through the HDR XPSNR search as HDR10 targets; other Dolby Vision profiles remain on adaptive output `2`. A successful fallback records policy `adaptive-av1-hdr10-fallback-v2`. Post-encode validation still requires AV1, 10-bit, the original PQ/BT.2020 color identity, source Mastering Display and meaningful non-zero MaxCLL/MaxFALL metadata when present, all audio/subtitle streams, Matroska and duration parity before replacement. Zero/zero content-light placeholders are treated as unspecified HDR10 metadata and do not block an otherwise valid HDR10 result.

Some malformed SDR files declare a YUV pixel format together with the RGB/GBR matrix. NVENC rejects that contradictory tag before encoding any frame. The managed adaptive node normalizes only this impossible YUV+GBR SDR combination to BT.709 for both its samples and final output; genuine GBR pixel formats and HDR metadata are not rewritten.

Existing historical results can be reconstructed read-only from Tdarr's own SQLite job index and JobReports:

```text
node reconstruct-preservation-history.js --json
```

The dry run only reports coverage. After a verified dashboard backup and deployment of migration `018_preservation_evidence.sql`, add `--apply`. The tool posts small batches of 10 to `POST /api/webhooks/tdarr-quality/history` (the endpoint accepts at most 100); the endpoint only upgrades an existing `legacy-unspecified` run or an exact-reason transition run that still lacks evidence, always with an exact path-matched JobReport. It never creates a run or queues media. Repeating the import is safe and returns already-upgraded rows as skipped.

Run `node install-preservation-flow.js --url=http://tdarr:8265` for a read-only preflight. After a verified Tdarr database/Flow backup, wait until every Tdarr worker is idle and add `--apply` to idempotently migrate the two known flows. The installer refuses live writes while any worker is active, validates all required node IDs and exclusive replacement/failure wiring, then reads both documents back afterward.

Send `sourcePath` exactly as Tdarr sees it (for example `/mnt/media/Films/...`). The dashboard reverses `TDARR_PATH_MAPPINGS_JSON` before matching the result to the canonical Sonarr/Radarr media path. This keeps the quality result linked to the same library item even when Arr and Tdarr use different mount points. Configure a complete mapping for every Tdarr library; an unmapped path is deliberately retained as unlinked evidence instead of being guessed.

```json
{
  "externalRunId": "tdarr-job-unique-id",
  "sourcePath": "/media/films/example.mkv",
  "outputPath": "/temp/example-av1.mkv",
  "state": "completed",
  "encoder": "av1_nvenc",
  "cq": 23,
  "preset": "p7",
  "sourceSizeBytes": 42000000000,
  "outputSizeBytes": 12800000000,
  "startedAt": "2026-08-25T12:00:00Z",
  "completedAt": "2026-08-25T12:35:00Z",
  "comparisons": [
    {
      "metric": "vmaf",
      "model": "vmaf_v0.6.1",
      "modelVersion": "v0.6.1",
      "meanScore": 96.3,
      "percentile1": 88.4,
      "percentile5": 92.1,
      "threshold": 95,
      "passed": true
    }
  ],
  "validation": {
    "hdrMetadataPassed": true,
    "audioPassed": true,
    "subtitlesPassed": true,
    "containerPassed": true,
    "details": "HDR10 mastering metadata and all mapped streams preserved"
  }
}
```

For SDR, record the selected VMAF model and version. For HDR, use the configured HDR-capable comparison path (for example XPSNR) and set `metric` to `xpsnr`. A completed run remains `qc-pending` until at least one objective comparison and the stream validation are present. Any failed comparison or stream check moves it to `qc-failed`.

This endpoint only records results. It does not submit or delete media, and it is protected by the same rate limit and shared secret as the Arr webhook endpoints.
