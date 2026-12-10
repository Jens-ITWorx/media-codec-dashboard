// Run with the production FFmpeg build (libvmaf + libx264), in a disposable
// writable directory. All generated media is synthetic; no library writes.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const reporter = require("./report-quality");
const binary = process.argv[2];
const directory = process.argv[3];
if (!binary || !directory) throw new Error("Usage: node frame-alignment.integration.js /path/ffmpeg /disposable/directory");
fs.mkdirSync(directory, { recursive: true });
const source = path.join(directory, "source.mkv");
const output = path.join(directory, "output.mp4");
const degraded = path.join(directory, "degraded.mp4");
const jittered = path.join(directory, "jittered.mkv");
const shifted = path.join(directory, "shifted.mp4");
const run = args => execFileSync(binary, ["-hide_banner", "-nostdin", "-loglevel", "error", ...args], { timeout: 60000 });
run(["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24000/1001:duration=12", "-threads", "2", "-c:v", "ffv1", source]);
run(["-i", source, "-threads", "2", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "0", "-video_track_timescale", "24000", output]);
run(["-i", source, "-vf", "boxblur=8:2", "-threads", "2", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", degraded]);
run(["-i", source, "-vf", "settb=AVTB,setpts=(N+0.5*mod(floor(N/5)\\,2))*1001/(24000*TB)", "-fps_mode", "passthrough", "-enc_time_base", "1/1000", "-threads", "2", "-c:v", "ffv1", jittered]);
run(["-i", source, "-vf", "trim=start_frame=1,setpts=PTS-STARTPTS", "-threads", "2", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "0", shifted]);
const probe = file => JSON.parse(execFileSync(path.join(path.dirname(binary), "ffprobe"), ["-v", "error", "-show_streams", "-of", "json", file], { encoding: "utf8" })).streams[0];
(async () => {
  const original = probe(source);
  const results = {};
  for (const [name, file] of [["lossless", output], ["degraded", degraded]]) {
    results[name] = await reporter.compareFinalOutput(binary, source, file, "vmaf", 11, 0, 0, "yuv420p", reporter.comparisonTiming(original, probe(file)));
  }
  assert.ok(results.lossless.score > 99, JSON.stringify(results));
  assert.ok(results.degraded.score < 95, JSON.stringify(results));
  results.jittered = await reporter.compareFinalOutput(binary, jittered, output, "vmaf", 11, 0, 0, "yuv420p", reporter.comparisonTiming(probe(jittered), probe(output)));
  assert.ok(results.jittered.score > 99, JSON.stringify(results));
  results.shifted = await reporter.compareFinalOutput(binary, source, shifted, "vmaf", 11, 0, 0, "yuv420p", reporter.comparisonTiming(original, probe(shifted)));
  assert.ok(results.shifted.score < 95, JSON.stringify(results));
  results.xpsnr = await reporter.compareFinalOutput(binary, jittered, output, "xpsnr", 11, 0, 0, "yuv420p10le", reporter.comparisonTiming(probe(jittered), probe(output)));
  assert.ok(results.xpsnr.score > 60, JSON.stringify(results));
  console.log(JSON.stringify(results));
})().catch(error => { console.error(error); process.exitCode = 1; });
