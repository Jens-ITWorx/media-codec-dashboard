# Codec Lab

Codec Lab builds reference codecs and measures fixed, redistributable video segments in a local workspace. The dashboard consumes only experiment JSON through the [results bridge](../../docs/CODEC_LAB_BRIDGE.md).

## Corpus v1

[`corpus.json`](corpus.json) records the upstream source, license, reference segment, exact SHA-256, frame count, duration, dimensions, frame rate, pixel format, chroma, bit depth and available color metadata.

| Source | Upstream | Baseline segment | Stratum |
|---|---|---|---|
| FourPeople, Johnny, KristenAndSara, Vidyo1, Vidyo3, Vidyo4 | Xiph lossless Y4M, 1280 × 720, 60 fps, 600 frames | Frames 0–64 of each source | SDR conferencing |
| Big Buck Bunny | Xiph lossless 360p24 Y4M in XZ, 14,315 frames | Frames 960–1024 | SDR animation and texture |

The [Xiph archive](https://media.xiph.org/video/derf/) identifies the six conferencing clips as public domain. Big Buck Bunny excerpts carry the attribution © 2008, Blender Foundation / www.bigbuckbunny.org. The lab extracts a segment with unchanged picture samples. [Blender Foundation license and attribution](https://peach.blender.org/about/), [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).

The smoke profile takes the first eight frames of each listed segment and has its own hashes. The baseline uses 65 frames per sequence to keep the initial matrix bounded. Missing primaries, transfer, matrix and range tags are recorded as unspecified. This corpus supports SDR 8-bit 4:2:0 evaluation for its documented strata. HDR, 4K, grain and screen content require a future corpus version with their own verified sources.

Requires Python 3.11+, curl 7.83+ with a functioning TLS trust store, Git, CMake, Perl and a C/C++ compiler for AVM, and FFmpeg with the PSNR and SSIM filters. The default cache lives in `tools/codec-lab/.cache`. The baseline requires about 560 MB for references plus room for download scratch data and decoded outputs. The fetcher uses a fixed HTTPS byte range without redirects and verifies the segment hash before promoting it into the cache. Existing files are rehashed on use. `verify` also checks Y4M shape and the exact frame count.

```sh
python tools/codec-lab/corpus.py fetch --profile smoke --sample four-people
python tools/codec-lab/corpus.py verify --profile smoke --sample four-people
python tools/codec-lab/corpus.py fetch
python tools/codec-lab/corpus.py verify
```

## AV2 reference baseline

- The codec definition is the [AV2 v1.0.0 Bitstream & Decoding Process Specification](https://av2.aomedia.org/v1.0.0/index.html), released 28 May 2026. The matching [AVM v1.0.0](https://github.com/AOMediaCodec/avm/releases/tag/v1.0.0) encoder and decoder are built from commit `966a7d7cd6fcf60360caf5dc413b2aeeb65e144d`. The build writes the toolchain and both binary hashes to a receipt. The runner validates the receipt and executable hashes before starting.
- The frozen methodology reference is [AOM CTC v8.0, CWG-F384o](https://aomedia.org/docs/CWG-F384o_AV2_CTC_v8.pdf), October 2025, sections 4.2 and 5. Its named comparison anchor is `research-alt-v1-anchor_r4.0` and its minimum development test tag is `research-v12.0.0`. [`av2-lock.json`](av2-lock.json) records each exact commit. The released AVM build in this lab plays the role of the local AV2 anchor. [The later v9 methodology](https://aomedia.org/docs/CWG-G082o_AV2_CTC_v9.pdf) is referenced by the [upstream CTC runner guide](https://aomedia.googlesource.com/avm/%2B/c6219d5be733fb295437f0a329a5cef90b7ec301/tools/convexhull_framework/USER_GUIDE.md).
- This is a local CTC-informed random-access profile. It uses the public segments above (outside the official v8 CTC test set), 65 display frames, a 32-frame keyframe distance, speed 6, AVM's default per-level configuration and four of the v8 RA QPs (110, 160, 210, 235). Both CPU profiles disable optional TensorFlow Lite encoder pruning so AVM can build without fetching third-party code. The run preserves source pixel depth and chroma, uses one tile and one thread, and measures PSNR and SSIM with FFmpeg. Official CTC scores require the CTC sources, settings and measurement tools.

```sh
python tools/codec-lab/build_avm.py --target-cpu x86_64
python tools/codec-lab/av2.py --profile smoke --sample four-people --results tools/codec-lab/results/smoke
python tools/codec-lab/av2.py --results tools/codec-lab/results/av2-v1
python tools/codec-lab/av2.py --resume --results tools/codec-lab/results/av2-v1
python tools/codec-lab/av2.py --verify --results tools/codec-lab/results/av2-v1
```

The `x86_64` profile requires NASM on PATH and records its version and executable SHA-256. On Windows, the [official NASM 3.02 archive](https://www.nasm.us/pub/nasm/releasebuilds/3.02/win64/) can be unpacked into lab scratch after verifying the ZIP SHA-256 in [`av2-lock.json`](av2-lock.json). The `generic` profile remains available where an assembler is unavailable. Keep these CPU profiles in separate AVM workspaces when comparing encode or decode times.

On Windows, CMake may be outside PATH. Pass `--cmake <path-to-cmake.exe>` and, if needed, `--generator "Visual Studio 18 2026"` or `--generator Ninja` from an x64 Visual Studio developer prompt. Set an alternate corpus cache with `corpus.py --cache` and `av2.py --cache`. Set an alternate AVM workspace with `build_avm.py --workspace` and `av2.py --avm-workspace`.

The runner atomically checkpoints `raw-report.json` after each verified point and sets `complete` after the requested matrix finishes. Keep the result directory, corpus cache and toolchain in persistent storage. On restart, use `--resume` with the same options. The runner rechecks saved points and their provenance, then retries the interrupted point and measures the remaining points. Partial output is renamed with an `.interrupted-*` suffix. `--verify` independently rechecks all retained evidence and requires a complete matrix. The result directory admits one runner at a time.

The Windows scheduler can launch `python run_av2_job.py <job-directory>` with the verified AVM workspace in `avm`, cached baseline references in `cache` and `ffmpeg.exe` in the job directory. Create `ffmpeg-receipt.json` in that directory before scheduling the job. The job checks the binary hash against the receipt at each start.

```powershell
$ffmpeg = (Resolve-Path .\ffmpeg.exe).Path
$version = (& $ffmpeg -version)[0]
@{version = $version; sha256 = (Get-FileHash -LiteralPath $ffmpeg).Hash.ToLowerInvariant()} |
    ConvertTo-Json | Set-Content -Encoding utf8 .\ffmpeg-receipt.json
```

The job resumes into `results`, appends to `run.log` and writes `verified.json` with the report SHA-256 after all 28 points pass the final check.

Each point keeps its OBU, decoded Y4M, logs and an `experiment.json` export for the dashboard [experiment schema](../../docs/schemas/codec-lab-experiment.schema.json). Encoding and decoding wall clocks include process startup and local output I/O. Run comparisons on the same host, toolchain class and load conditions. Bitrate is OBU bytes × 8 divided by exact reference duration. The decoder must produce all reference display frames at the expected dimensions, bit depth and chroma siting. AVM writes `C420` for top-left siting, which differs from the corpus's `C420jpeg` marker. The lab retains the raw decoder output and its SHA-256. For the raw OBU decoder's absent clock (`F0:0`), it annotates only the Y4M header with the reference cadence and keeps the separate metric input hash. An explicit conflicting clock fails verification. FFmpeg pairs frames by ordinal using a common time base. Both metric logs must contain all frame indices.

PSNR is FFmpeg's aggregate YUV average in dB and SSIM is FFmpeg's aggregate YUV score. FFmpeg version and SHA-256 are in the raw report. The metrics are tied to decoded pixel samples. Review paired sources and outputs if they disagree or the content shows artifacts aggregate scores can miss. VMAF, CAMBI, HDR metrics and subjective review are outside this baseline's measured metric set.

The [generic CPU diagnostic](evidence/av2-generic-bbb-qp235-diagnostic.raw.json) captures one real Big Buck Bunny smoke point at QP 235. AVM encoded and decoded eight display frames, producing an OBU of 1,099 bytes, PSNR of 28.834515 dB and SSIM of 0.766910. The measured wall clocks were 251.038 s for encoding and 1.873 s for decoding while other local work was running. The [point's import payload](evidence/av2-generic-bbb-qp235-diagnostic.experiment.json) uses the dashboard schema. This diagnostic proves the reference-to-metrics pipeline for one point.

Use the RD analysis to assess matched multi-point curves over their shared quality interval. An individual point, smoke run, non-monotonic curve or unsupported corpus stratum cannot support a claim of improvement over AV2.
