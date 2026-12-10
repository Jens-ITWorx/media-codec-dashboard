import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyPlaybackCompatibility } from "../domain/playbackCompatibility";
import { createQualityReportStore } from "../services/qualityReportStore";

const measured = { playback_metadata_version: 1, dolby_vision: true, dovi_profile: 5, dovi_bl_signal_compatibility_id: 0, dovi_bl_present_flag: 1, dovi_el_present_flag: 0, codec: "hevc", bit_depth: 10, color_transfer: "smpte2084", color_primaries: "bt2020" };
describe("HDR10 playback compatibility", () => {
  it("does not mistake PQ tags on profile 5 for an HDR10 fallback", () => {
    expect(classifyPlaybackCompatibility(measured).status).toBe("dolby-vision-only");
    for (const patch of [{ dovi_metadata_conflict: true }, { dovi_profile: null }, { dovi_el_present_flag: null }, { bit_depth: 8 }, { codec: "unknown" }, { probe_error: "failed" }, { dovi_bl_signal_compatibility_id: 1 }]) expect(classifyPlaybackCompatibility({ ...measured, ...patch }).status).toBe("review");
  });
  it("accepts verified HDR10 bases and keeps unsupported combinations under review", () => {
    for (const [profile, id] of [[7, 6], [8, 1]]) expect(classifyPlaybackCompatibility({ ...measured, dovi_profile: profile, dovi_bl_signal_compatibility_id: id, dovi_el_present_flag: profile === 7 ? 1 : 0 }).status).toBe("hdr10-base");
    for (const patch of [{ dovi_profile: 8, dovi_bl_signal_compatibility_id: 6 }, { dovi_profile: 8, dovi_bl_signal_compatibility_id: 1, color_transfer: "arib-std-b67" }]) expect(classifyPlaybackCompatibility({ ...measured, ...patch }).status).toBe("review");
    for (const patch of [{ dovi_el_present_flag: 1 }, { codec: "unknown" }, { bit_depth: 8 }, { probe_error: "failed" }]) expect(classifyPlaybackCompatibility({ ...measured, dovi_profile: 8, dovi_bl_signal_compatibility_id: 1, ...patch }).status).toBe("review");
    expect(classifyPlaybackCompatibility({ hdr_type: "Dolby Vision" }).status).toBe("not-assessed");
    expect(classifyPlaybackCompatibility({ playback_metadata_version: 1, dolby_vision: false }).status).toBe("not-dolby-vision");
  });
  it("separates replacement for playback from source quality and exposes the reason filter", () => {
    const dir = mkdtempSync(join(tmpdir(), "playback-policy-"));
    try {
      const file = join(dir, "report.json");
      writeFileSync(file, JSON.stringify([{ ...measured, path: "/media/DV.mkv", redownload_priority: 0, source_confidence: "high" }, { ...measured, path: "/media/Unknown.mkv", dovi_profile: 8, dovi_bl_signal_compatibility_id: 6, redownload_priority: 0 }, { path: "/media/Legacy.mkv", codec: "hevc", hdr_type: "Dolby Vision" }]));
      const store = createQualityReportStore(file);
      const workspace = store.list({ sourceReason: "playback-dolby-vision-only" });
      expect(workspace.items).toHaveLength(1);
      expect(workspace.items[0]).toMatchObject({ redownloadPriority: 0, workflowLane: "replace", sourceDisposition: { code: "replace-required", reasonCode: "playback-dolby-vision-only" }, codecDisposition: { code: "blocked" } });
      expect(store.list({ sourceReason: "playback-hdr10-fallback-unconfirmed" }).items[0].decision.code).toBe("manual-review");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

