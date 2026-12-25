# Pinned XPSNR parser correction

Upstream: https://github.com/alexheretic/ab-av1 at `18c2c027b8dd248ef60f7c2d4b8ddc6eb53805e4` (v0.11.7, MIT).

`xpsnr-interleaved-summary.patch` accepts the minimum-score continuation only when FFmpeg identifies it as output from `Parsed_xpsnr_`. FFmpeg can insert a muxer warning between the channel scores and this continuation. The original parser requires `XPSNR` and `minimum:` on one line and rejects that otherwise valid summary. Other filters and malformed numbers remain rejected. No metric, threshold, sample count or encoder setting changes.

The patch includes an upstream Rust regression test using the observed interleaved summary. Build against the pinned upstream Cargo.lock, normalize `src/xpsnr.rs` from CRLF to LF before applying the patch, then run:

```sh
patch -p1 < xpsnr-interleaved-summary.patch
cargo test --release --locked xpsnr::test
cargo build --release --locked
```

The builder is Rust 1.98.0 from `rust@sha256:a10e64dd139b7387337c7fbe8aca31b959b57b2fd4c8ae20a02cf1d6ea424dce`, with Alpine `build-base` and `patch` installed. Upstream requires current stable Rust; Rust 1.90 cannot compile its existing formatting code. Limit build concurrency to two jobs and keep builds outside media directories. The resulting musl executable is installed alongside the original as `/app/configs/vmaf-tools/ab-av1-mfc-0.11.7.1`; never overwrite a running executable. Record its SHA-256 and runtime tests in the private release proof.

Flow version `media-fidelity-analysis-budget-2026.15` selects this binary and gives native-resolution adaptive analysis a bounded 90-minute budget. Install and verify the binary on the node before migrating paused, idle Flows. The final independent quality gate remains mandatory. Rollback uses the previous Flow document and the untouched original analyzer binary.

Verified artifact SHA-256: `d9c204bbfe79e01496b9b117f87824f1275cda878e383aefffbd0ab2e6859947`. Eight targeted Rust tests passed. A node-level CLI reproduction fails with the original analyzer and returns 42.668 with this artifact; an unrelated filter's minimum remains rejected. Real FFmpeg comparison output is unchanged (38.3088).

# GPU VMAF (0.11.7.3)

`vmaf-cuda.patch` applies on top of the XPSNR patch. When the environment variable `AB_AV1_VMAF_CUDA_FFMPEG` names an ffmpeg built with `libvmaf_cuda`, ab-av1 runs 8-bit 4:2:0 (`yuv420p`) VMAF comparisons with that ffmpeg: same model and options (minus `n_threads`, which `libvmaf_cuda` does not have), same frame pairing, same pixel-format conversion on the CPU, then `hwupload_cuda` and `libvmaf_cuda`. Comparisons in any other pixel format, or without a known one, keep CPU `libvmaf` on the regular ffmpeg. Decoding stays on the CPU on purpose: NVDEC plus `scale_cuda` converts 10-bit sources to 8-bit differently and moved scores by up to 0.08 VMAF in calibration. Without the variable nothing changes, and XPSNR is untouched. Build as above:

```sh
patch -p1 < xpsnr-interleaved-summary.patch
patch -p1 < vmaf-cuda.patch
cargo test --release --locked vmaf
cargo test --release --locked xpsnr::test
cargo build --release --locked
```

Installed as `/app/configs/vmaf-tools/ab-av1-mfc-0.11.7.3`, SHA-256 `6dc7bf093f4fa8d012f41f4887a65e71ada767172565a6dd7d3584b028214df3`; 15 vmaf tests (including `vmaf_cuda_only_for_8bit_420` and `vmaf_lavfi_cuda`) and 8 xpsnr tests passed.

## Incident: 0.11.7.2 and 10-bit sources (2026-11-17)

0.11.7.2 sent every VMAF comparison to `libvmaf_cuda`. In FFmpeg 8.1 that filter rejects `yuv420p10le` (`Unsupported input format`), so every quality search of a 10-bit source failed. Between 06:03 and 09:38 UTC 31 files ended as `quality-sample-failed`; the sources were kept. The calibration had converted every clip to `yuv420p` and therefore did not exercise 10-bit. Mitigation at 09:43 UTC: the libvmaf_cuda ffmpeg was renamed, which makes the Flow fall back to CPU VMAF. 0.11.7.3 limits the GPU to `yuv420p` and was verified end to end on the server: a 10-bit HEVC source runs CPU libvmaf with scores identical to 0.11.7.1 (0.11.7.2 reproduces the failure), an 8-bit source runs on the GPU with scores identical to the CPU in 22 s instead of 47 s.

## ffmpeg with libvmaf_cuda

`ffmpeg-vmafcuda/build.sh` builds FFmpeg n8.1 with libvmaf v3.0.0 (CUDA, built-in models), dav1d 1.5.1 and nv-codec-headers n13.0.19.0 in `nvidia/cuda:12.8.1-devel-ubuntu24.04`, for the RTX 4080 SUPER (sm_89). libvmaf v3.0.0 embeds its CUDA kernels with `xxd --include`, which does not NUL-terminate the PTX; `cuModuleLoadData` then fails with `init_fex_cuda: Assertion '0' failed`. The build swaps in `ptx2c.py`, which writes the same array names plus a terminating NUL. Run with `--cpus=4`, mounting `build.sh` at `/build.sh`, `ptx2c.py` at `/ptx2c.py` and an output directory at `/out`. The binary needs the driver's `libcuda.so.1` at runtime (present in tdarr_node, Ubuntu 24.04 / glibc 2.39). Installed as `/app/configs/vmaf-tools/ffmpeg-vmafcuda-n8.1/bin/ffmpeg`, SHA-256 `b598c18cff15fc9bf40b5dd980f00701261a8d7cc5c8d0e2abf26abb0174eedf`. It is used only for metrics; encodes keep the BtbN n8.1 build.

## Calibration (2026-11-17)

Five 60-second SDR 1080p clips (H.264 web, grainy 1977 film, live-action and 2D/CG animation Blu-ray, 8- and 10-bit sources), each encoded with av1_nvenc at CQ 26/32/38 and compared after conversion to `yuv420p`, scored with CPU libvmaf (BtbN n8.1, `n_threads=2`) and with libvmaf_cuda: 13 pairs, largest difference 0.000075 VMAF. CPU time per comparison fell from 145-193 s to 36-65 s; wall time from 59-82 s to 10-20 s. An end-to-end 8-bit `crf-search` (3 samples, same arguments as the Flow) made identical CRF decisions and scores (one sample 94.99 vs 94.98) with 2m06 instead of 7m53 CPU time. 10-bit comparisons were not calibrated because they now stay on the CPU.

Flow version `media-fidelity-gpu-vmaf-search-2026.37` (`tdarr-quality-reporter/gpu-vmaf-search.js`) selects 0.11.7.3, upgrades a 2026.36 Flow in place, and sets the variable only when the ffmpeg is executable; otherwise the search stays on the CPU. The independent final check deliberately keeps CPU libvmaf, so a GPU-side fault cannot pass both gates. Rollback: previous Flow document; 0.11.7.1 stays installed.
