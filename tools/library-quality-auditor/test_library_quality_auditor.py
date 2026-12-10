import importlib.util
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest


MODULE_PATH = pathlib.Path(__file__).with_name("library_quality_auditor.py")
SPEC = importlib.util.spec_from_file_location("library_quality_auditor", MODULE_PATH)
assert SPEC and SPEC.loader
AUDITOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(AUDITOR)


class CsvSafetyTests(unittest.TestCase):
    def test_neutralizes_formula_prefixes_but_keeps_numbers(self) -> None:
        for value in ("=1+1", "+cmd", "-2+3", "@SUM(A1:A2)", "\t=1+1", "\r=1+1", "  =1+1"):
            with self.subTest(value=value):
                self.assertTrue(AUDITOR.neutralize_spreadsheet_formula(value).startswith("'"))
        self.assertEqual(AUDITOR.neutralize_spreadsheet_formula(-42), -42)
        self.assertEqual(AUDITOR.neutralize_spreadsheet_formula("safe title"), "safe title")


class VideoStreamSelectionTests(unittest.TestCase):
    def test_prefers_motion_video_over_larger_unflagged_cover_art(self) -> None:
        streams = [
            {
                "index": 0,
                "codec_type": "video",
                "codec_name": "mjpeg",
                "width": 1650,
                "height": 2068,
                "disposition": {"attached_pic": 0, "default": 1},
            },
            {
                "index": 1,
                "codec_type": "video",
                "codec_name": "av1",
                "width": 1920,
                "height": 1080,
                "duration": "7200.0",
                "disposition": {"attached_pic": 0, "default": 0},
            },
        ]

        selected = AUDITOR.choose_video_stream(streams)

        self.assertIsNotNone(selected)
        self.assertEqual(selected["index"], 1)

    def test_keeps_legitimate_mjpeg_video_when_no_motion_codec_exists(self) -> None:
        streams = [
            {
                "index": 2,
                "codec_type": "video",
                "codec_name": "mjpeg",
                "width": 1920,
                "height": 1080,
                "duration": "1800.0",
                "nb_frames": "45000",
                "disposition": {"attached_pic": 0, "default": 1},
            },
        ]

        selected = AUDITOR.choose_video_stream(streams)

        self.assertIsNotNone(selected)
        self.assertEqual(selected["index"], 2)


class Av1HealthTests(unittest.TestCase):
    @staticmethod
    def item(index: int, *, deep: bool = False, block: float | None = None, blur: float | None = None) -> dict:
        return {
            "audit_version": "1.4.0",
            "path": f"/media/av1-{index}.mkv",
            "codec": "av1",
            "height": 1080,
            "fps": 24,
            "bit_depth": 10,
            "hdr_type": "SDR",
            "equivalent_h264_bppf": 0.02 + index * 0.005,
            "deep_analyzed": deep,
            "block_mean": block,
            "blur_mean": blur,
            "deep_error": "",
            "probe_error": "",
            "redownload_priority": 0,
        }

    def test_marks_metadata_only_av1_as_pending_and_builds_a_cohort(self) -> None:
        results = [self.item(index) for index in range(8)]

        AUDITOR.enrich_av1_health(results)

        self.assertEqual(results[0]["audit_version"], "1.6.0")
        self.assertEqual(results[0]["av1_health_status"], "not-assessed")
        self.assertEqual(results[0]["av1_cohort_size"], 8)
        self.assertIsNotNone(results[0]["av1_density_percentile"])

    def test_requires_multiple_strong_signals_for_probable_loss(self) -> None:
        results = [self.item(index, deep=True, block=1.0, blur=6.0) for index in range(8)]
        results[0]["block_mean"] = 1.2
        results[0]["blur_mean"] = 19.0

        AUDITOR.enrich_av1_health(results)

        self.assertEqual(results[0]["av1_health_status"], "probable-loss")
        self.assertEqual(results[1]["av1_health_status"], "no-anomalies")
        self.assertIn("Meerdere onafhankelijke signalen", " ".join(results[0]["av1_health_reasons"]))

    def test_treats_decode_errors_as_technical_failures(self) -> None:
        result = self.item(0, deep=True, block=1.0, blur=6.0)
        result["deep_error"] = "sample 10s: exit 1"

        AUDITOR.enrich_av1_health([result])

        self.assertEqual(result["av1_health_status"], "technical-failure")
        self.assertEqual(result["av1_health_risk"], 95)


class GenerationGuardTests(unittest.TestCase):
    def test_rejects_same_size_replacement_during_scan(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "source.mkv"
            path.write_bytes(b"old!")
            first = path.stat()
            result = {
                "path": str(path),
                "size_bytes": first.st_size,
                "mtime_ns": first.st_mtime_ns,
                "source_fingerprint": AUDITOR.source_fingerprint(first.st_size, first.st_mtime_ns),
                "probe_error": "",
            }
            path.write_bytes(b"new!")
            os.utime(path, ns=(first.st_atime_ns, first.st_mtime_ns + 1_000_000))

            changed = AUDITOR.revalidate_result_generations([result])

            self.assertEqual(changed, 1)
            self.assertTrue(result["generation_stale"])
            self.assertIn("oudere bestandsgeneratie", result["probe_error"])

    def test_cache_merge_keeps_deep_evidence_for_same_generation(self) -> None:
        current = {"size_bytes": 100, "mtime_ns": 200, "deep_analyzed": True, "block_mean": 1.1}
        incoming = {"size_bytes": 100, "mtime_ns": 200, "deep_analyzed": False}

        self.assertIs(AUDITOR.merge_cache_entries(current, incoming), current)


if __name__ == "__main__":
    unittest.main()


class PlaybackMetadataTests(unittest.TestCase):
    def test_records_dovi_configuration_without_inventing_fallback(self) -> None:
        data = {"side_data_list": [{"side_data_type": "DOVI configuration record", "dv_profile": 5, "dv_bl_signal_compatibility_id": 0, "bl_present_flag": 1, "el_present_flag": 0}]}
        result = AUDITOR.playback_metadata(data)
        self.assertTrue(result["dolby_vision"])
        self.assertEqual(result["dovi_profile"], 5)
        self.assertEqual(result["dovi_bl_signal_compatibility_id"], 0)
        self.assertFalse(result["dovi_metadata_conflict"])
        conflict = AUDITOR.playback_metadata(data, {"frames": [{"side_data_list": [{"dv_profile": 8}]}]})
        self.assertTrue(conflict["dovi_metadata_conflict"])
        self.assertIsNone(conflict["dovi_profile"])
        self.assertFalse(AUDITOR.playback_metadata({"color_transfer": "smpte2084"})["dolby_vision"])

    def test_refreshes_playback_metadata_without_losing_deep_samples(self) -> None:
        current = {"mtime_ns": 10, "size_bytes": 20, "deep_analyzed": True, "block_mean": 4.2}
        incoming = {"mtime_ns": 10, "size_bytes": 20, "deep_analyzed": False, "block_mean": None, "playback_metadata_version": 1, "dovi_profile": 5}
        merged = AUDITOR.merge_cache_entries(current, incoming)
        self.assertTrue(merged["deep_analyzed"])
        self.assertEqual(merged["block_mean"], 4.2)
        self.assertEqual(merged["dovi_profile"], 5)
        self.assertEqual(merged["playback_metadata_version"], 1)


RUNNER_PATH = pathlib.Path(__file__).with_name("run-unraid-scheduled-audit.sh")


class ScheduledRunnerDatabasePathTests(unittest.TestCase):
    def test_defaults_to_the_direct_cache_path_of_the_live_database(self) -> None:
        text = RUNNER_PATH.read_text(encoding="utf-8")
        self.assertIn("MEDIA_FIDELITY_DATABASE:-/mnt/cache/appdata/media-codec-dashboard/data/", text)

    @unittest.skipUnless(shutil.which("sh"), "needs a POSIX shell")
    def test_refuses_the_shfs_path_before_touching_anything(self) -> None:
        env = {**os.environ, "MEDIA_FIDELITY_DATABASE": "/mnt/user/appdata/media-codec-dashboard/data/media-codec-dashboard.db"}
        result = subprocess.run(["sh", str(RUNNER_PATH), "quick"], env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 2)
        self.assertIn("/mnt/user", result.stderr)

    @unittest.skipUnless(shutil.which("sh"), "needs a POSIX shell")
    def test_refuses_invalid_deep_priority_before_touching_anything(self) -> None:
        for value in ("invalid", "101"):
            with self.subTest(value=value):
                env = {**os.environ, "MEDIA_FIDELITY_DEEP_MIN_PRIORITY": value}
                result = subprocess.run(["sh", str(RUNNER_PATH), "deep"], env=env, capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 2)
                self.assertIn("MEDIA_FIDELITY_DEEP_MIN_PRIORITY", result.stderr)
