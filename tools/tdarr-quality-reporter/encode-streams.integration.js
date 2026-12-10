// Explicit integration check: only tiny synthetic media in a fresh temp folder.
// Usage: node encode-streams.integration.js /path/ffmpeg /path/ffprobe
// CPU coverage does not claim to reproduce the production NVENC + Dolby Vision failure.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { alignEncodeFailureHandling } = require("./install-preservation-flow");
const reporter = require("./report-quality");

const [ffmpeg, ffprobe] = process.argv.slice(2);
if (!ffmpeg || !ffprobe) throw new Error("Supply explicit FFmpeg and FFprobe binaries (libx265 and libaom-av1 required)");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mcd-encode-streams-"));
const source = path.join(directory, "source.mkv");
const subtitle = path.join(directory, "captions.srt");
fs.writeFileSync(subtitle, "1\n00:00:00,000 --> 00:00:00,800\nSynthetic caption\n");
const invoke = (binary, args) => spawnSync(binary, args, { encoding: "utf8", timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
const ffmpegVersion = invoke(ffmpeg, ["-version"]);
const ffprobeVersion = invoke(ffprobe, ["-version"]);
assert.equal(ffmpegVersion.status, 0, ffmpegVersion.error?.message || ffmpegVersion.stderr);
assert.equal(ffprobeVersion.status, 0, ffprobeVersion.error?.message || ffprobeVersion.stderr);
const encoders = invoke(ffmpeg, ["-hide_banner", "-encoders"]);
assert.equal(encoders.status, 0, encoders.error?.message || encoders.stderr);
assert.match(encoders.stdout, /libx265/);
assert.match(encoders.stdout, /libaom-av1/);
const run = args => {
  const result = invoke(ffmpeg, ["-hide_banner", "-nostdin", "-loglevel", "error", ...args]);
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return result;
};
const probe = file => {
  const result = invoke(ffprobe, ["-v", "error", "-count_frames", "-show_streams", "-of", "json", file]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).streams;
};
const colors = ["-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc", "-color_range", "tv"];
run(["-f", "lavfi", "-i", "testsrc2=size=64x64:rate=6:duration=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-i", subtitle,
  "-map", "0:v", "-map", "1:a", "-map", "2:s", "-c:v", "libx265", "-threads", "1", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
  "-x265-params", "pools=1:frame-threads=1:log-level=error:hdr10=1:repeat-headers=1:colorprim=9:transfer=16:colormatrix=9:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400",
  ...colors, "-c:a", "pcm_s16le", "-c:s", "srt", "-metadata:s:a:0", "language=nld", "-metadata:s:s:0", "language=eng", source]);

const flow = { flowPlugins: [{ pluginName: "ffmpegCommandCustomArguments", inputsDB: { outputArguments: "-cq {{{args.variables.user.qual}}}" } }] };
alignEncodeFailureHandling(flow);
const safetyArgs = flow.flowPlugins[0].inputsDB.outputArguments.split(" ").slice(2);
const output = path.join(directory, "output.mkv");
run(["-i", source, "-map", "0", "-c", "copy", "-c:v", "libaom-av1", "-cpu-used", "8", "-threads", "1", "-pix_fmt", "yuv420p10le", ...colors,
  "-bsf:v", "dovi_rpu=strip=1", ...safetyArgs, output]);
const original = probe(source);
const encoded = probe(output);
const video = encoded.find(stream => stream.codec_type === "video");
assert.equal(video.codec_name, "av1");
assert.equal(Number(video.nb_read_frames), 6);
assert.equal(video.pix_fmt, "yuv420p10le");
assert.equal(video.color_transfer, "smpte2084");
assert.equal(video.color_primaries, "bt2020");
assert.equal(video.color_space, "bt2020nc");
const streams = list => list.filter(stream => stream.codec_type !== "video").map(stream => [stream.codec_type, stream.codec_name, stream.tags?.language, stream.nb_read_frames]);
assert.deepEqual(streams(encoded), streams(original));
// Decode every output frame, independently of encoder exit status/header metadata.
run(["-xerror", "-i", output, "-map", "0:v:0", "-f", "null", "-"]);
const frameProbe = invoke(ffprobe, ["-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_frames", "-of", "json", output]);
assert.equal(frameProbe.status, 0, frameProbe.stderr);
const sideData = JSON.parse(frameProbe.stdout).frames[0].side_data_list;
assert.ok(sideData.some(item => item.side_data_type === "Mastering display metadata"));
assert.ok(sideData.some(item => item.side_data_type === "Content light level metadata"));
assert.doesNotMatch(JSON.stringify(sideData), /dovi|dolby vision/i);

// Audio and subtitles still produce a non-empty file after every video frame is dropped.
// Baseline FFmpeg exit 0 must not be mistaken for a valid video encode.
const emptyArgs = ["-i", source, "-map", "0", "-c", "copy", "-c:v", "libaom-av1", "-vf", "select=0", "-threads", "1"];
const baseline = path.join(directory, "empty-baseline.mkv");
run([...emptyArgs, baseline]);
assert.ok(!probe(baseline).some(stream => stream.codec_type === "video" && Number(stream.nb_read_frames) > 0));
const rejected = invoke(ffmpeg, ["-hide_banner", "-nostdin", "-loglevel", "error", ...emptyArgs, ...safetyArgs, path.join(directory, "empty-rejected.mkv")]);
assert.notEqual(rejected.status, 0);
assert.match(rejected.stderr, /empty/i);

// Exercise the same-path source-generation guard with two real, tiny HEVC files.
const sourceFingerprint = reporter.sourceFingerprint(source, fs.statSync(source));
const switchedSource = path.join(directory, "switched-source.mkv");
run(["-f", "lavfi", "-i", "testsrc2=size=64x64:rate=6:duration=2", "-threads", "1", "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
  "-x265-params", "pools=1:frame-threads=1:log-level=error", switchedSource]);
fs.copyFileSync(switchedSource, source);
assert.notEqual(reporter.sourceFingerprint(source, fs.statSync(source)), sourceFingerprint);
console.log(JSON.stringify({
  directory,
  ffmpegVersion: ffmpegVersion.stdout.split(/\r?\n/, 1)[0],
  ffprobeVersion: ffprobeVersion.stdout.split(/\r?\n/, 1)[0],
  encoder: "libaom-av1 (CPU)",
  decodedVideoFrames: Number(video.nb_read_frames),
  hdr10StaticMetadata: true,
  audioAndSubtitlesPreserved: true,
  emptyVideoRejected: true,
  samePathSourceSwitchRejectedByGenerationFingerprint: true,
  nvencDolbyVisionReproduction: false,
}));
