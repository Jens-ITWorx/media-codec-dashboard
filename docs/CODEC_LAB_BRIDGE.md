# Codec Lab bridge

## Purpose

Media Fidelity Control is the production decision/control plane. Codec research belongs in a separate reproducible lab so experimental encoders, unstable bitstreams and large sample corpora can never become an implicit production Tdarr dependency.

The integration boundary is therefore **results-only**: Codec Lab may export a bounded JSON experiment result; Media Fidelity Control may later import and visualize that result. Neither side grants the other permission to mutate library media.

## Research goals

The lab should support reproducible comparison of established and experimental codecs/encoders against a clean open sample corpus. Typical comparison axes:

- encoded size and bitrate;
- VMAF/PSNR/SSIM for SDR/reference workflows;
- XPSNR or another documented HDR-capable metric where appropriate;
- encode wall time and frames/second;
- decode wall time and frames/second;
- peak CPU/RAM/VRAM where measurable;
- encoder/decoder implementation, version and command provenance;
- pixel format, chroma subsampling, bit depth and HDR/color metadata preservation;
- stream/container integrity;
- RD curves and BD-rate/BD-quality derived from multiple quality points.

A single encode is evidence for one operating point, not a codec ranking.

## Clean sample corpus

The lab should keep only openly redistributable or locally licensed reference material. Every sample manifest entry needs at least:

- stable sample id;
- source title/description;
- source URL or provenance note;
- redistribution/license identifier;
- SHA-256 of the exact source file;
- duration, resolution, frame rate and bit depth;
- SDR/HDR classification and color metadata;
- content tags such as animation, grain, dark scene, high motion, texture, synthetic or screen content.

Do not copy the private media library into the research repository or public artifacts.

## Experiment identity

An experiment result is immutable evidence for one exact combination of:

- sample SHA-256;
- encoder implementation/version/build;
- codec/bitstream family;
- encoder arguments;
- decode implementation/version;
- host/GPU/driver/software environment;
- metric implementation/model/version;
- source and output hashes.

Changing any of those inputs creates a new experiment id.

## Import contract

The initial results-only contract is defined by:

- `docs/schemas/codec-lab-experiment.schema.json`
- `docs/examples/codec-lab-experiment.example.json`

The contract intentionally contains no production media path, Arr media id, Tdarr job id, API key, host IP, username or secret.

Dashboard import follows these rules:

1. validate the schema before persistence;
2. reject duplicate experiment ids unless the payload hash is identical;
3. keep research evidence in a separate namespace/table from production quality evidence;
4. display provenance and metric assumptions prominently;
5. never change source eligibility, Tdarr automation or QC thresholds automatically;
6. require a separate deterministic policy change before research conclusions affect production decisions.

### Dashboard import and results

An authenticated dashboard operator can POST one v1 experiment document to /api/codec-lab/experiments. Browser sessions use the existing CSRF token. A manual API client can use the dashboard's bearer authentication from a trusted operator session. Keep dashboard credentials outside the lab. For example, pass the Authorization header from a local protected file with curl --header @headers.txt and the exported result with --json @experiment.json.

The server validates the documented JSON Schema, caps the canonical payload at 64 KiB and requires public HTTPS source references (when present) and relative encoder arguments. Use sanitized provenance without private paths, credentials, internal hosts or personal identities. The source URL is evidence and is never dereferenced by the dashboard.

The API returns HTTP 201 on creation, HTTP 200 for a repeat with the same canonical SHA-256 and HTTP 409 for changed data under an existing ID. Key ordering and whitespace do not change identity. Each import uses a same-directory atomic no-overwrite publish into codec-lab-results beside the configured SQLite file. The directory is created on the first valid import. It is independent of the SQLite backup/restore flow and belongs in appdata filesystem backups when research evidence must be retained.

GET /api/codec-lab/experiments returns up to 25 experiments in ID order, with nextOffset when more are available. Use ?offset=N for subsequent pages. The dashboard shows them under Resultaten → Codec Lab. The feature imports experiment records and has no connection to the production quality tables, admission decisions, QC settings or queues.

## Baseline matrix

A useful first matrix should include multiple quality points per available encoder so RD curves can be derived. At minimum compare the encoders already relevant to the library and add newer families only when a reproducible implementation is available.

Each baseline run should keep resolution, frame rate, crop, colorspace and audio/subtitle policy constant. If an encoder requires a different container or pixel format, record that explicitly rather than silently normalizing results.

The standalone [Codec Lab workflow](../tools/codec-lab/README.md) pins AVM v1.0.0 and uses AOM CTC v8.0 as a methodology reference. It records the exact reference segment, encoder/decoder builds, operating points, metric tool, bitstream size and timing evidence for each run.

Run python tools/codec-lab/analyze.py ANCHOR.json CANDIDATE.json on the raw reports. It integrates shape-preserving PCHIP curves in log-bitrate over the shared quality range and gives per-sequence PSNR and SSIM BD-rate. It rejects nonmonotonic curves and duplicated points. Its claim gate requires a pinned AV2 anchor, two full profiles with the same corpus and environment, the same metric tool, all seven locked sequences with matching segment hashes, four distinct points per curve, at least 50% quality overlap in both curves and a bitrate gain of at least 2% on both metrics for every sequence. Diverging metrics flag a subjective-review case. The outcome describes objective bitrate at equal PSNR and SSIM for that corpus.

## Quality policy

- VMAF/SSIM/PSNR results are valid only when the reference/output alignment is correct.
- HDR comparisons must not silently tone-map unless the experiment explicitly studies tone mapping.
- Size comparisons alone are insufficient; a smaller encode that violates stream/HDR/color requirements is a failed operating point.
- Hardware encode results and software encode results are separate performance classes unless the experiment explicitly studies that trade-off.
- Never infer perceptual equivalence from one metric threshold across all content classes.

## Automation boundary

Codec Lab automation may download allowlisted open samples, encode disposable outputs and calculate metrics inside its own workspace. It must not:

- scan the production media library by default;
- overwrite source references;
- call Media Fidelity Control mutation endpoints;
- submit research outputs to Tdarr;
- change Arr profiles/searches;
- reuse production API credentials.

This boundary allows aggressive experimentation without weakening the production control plane.
