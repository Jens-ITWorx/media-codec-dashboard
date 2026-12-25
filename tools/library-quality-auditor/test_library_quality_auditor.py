import contextlib
import datetime
import errno
import importlib.util
import io
import json
import sys
from unittest.mock import patch
import os
import pathlib
import shutil
import subprocess
import tempfile
import types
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


class IncrementalAuditTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = pathlib.Path(directory.name)
        self.out = self.root / "out"
        self.cache = self.out / "audit-cache.json"
        self.report = self.out / "library-quality-audit.json"

    def run_scan(self, *args):
        def probe(_, path, timeout):
            stat = os.stat(path)
            return dict(path=path, name=os.path.basename(path), codec="hevc", playback_metadata_version=1,
                        size_bytes=stat.st_size, mtime_ns=stat.st_mtime_ns, audit_version=AUDITOR.VERSION,
                        source_fingerprint=AUDITOR.source_fingerprint(stat.st_size, stat.st_mtime_ns))

        argv = ["audit", "--output-dir", str(self.out), "--root", str(self.root), *args]
        with patch.object(AUDITOR.sys, "argv", argv), patch.object(AUDITOR, "probe_file", side_effect=probe) as calls:
            self.assertEqual(AUDITOR.main(), 0)
        return sorted(pathlib.Path(call.args[1]).name for call in calls.call_args_list)

    def test_change_delete_unchanged_and_partial_scan(self):
        a, b = self.root / "a.mkv", self.root / "b.mkv"
        a.write_bytes(b"old")
        b.write_bytes(b"two")
        self.assertEqual(self.run_scan(), ["a.mkv", "b.mkv"])
        with patch.object(AUDITOR.os, "replace", wraps=os.replace) as replace:
            self.assertEqual(self.run_scan(), [])
            self.assertNotIn(self.cache, [call.args[1] for call in replace.call_args_list])
        # Unraid's mover and a reboot give a file a new inode on /mnt/user: same size and
        # mtime is the same file, and its cached (deep) evidence stays.
        moved = self.root / "moved"
        moved.write_bytes(a.read_bytes())
        os.utime(moved, ns=(a.stat().st_atime_ns, a.stat().st_mtime_ns))
        moved.replace(a)
        self.assertEqual(self.run_scan(), [])
        a.write_bytes(b"newer")
        self.assertEqual(self.run_scan(), ["a.mkv"])
        b.unlink()
        self.assertEqual(self.run_scan("--limit", "1"), [])
        self.assertEqual(len(AUDITOR.load_cache(self.cache)), 2)
        self.assertEqual(self.run_scan(), [])
        self.assertEqual(len(AUDITOR.load_cache(self.cache)), 1)
        self.assertEqual([r["name"] for r in json.loads(self.report.read_text(encoding="utf-8"))], ["a.mkv"])

    def test_no_cache_also_skips_checkpoints(self):
        for i in range(26):
            (self.root / f"{i}.mkv").touch()
        self.assertEqual(len(self.run_scan("--no-cache")), 26)
        self.assertFalse(self.cache.exists())
        self.assertFalse(AUDITOR.cache_database(self.cache).exists())

    def test_concurrent_replacement_survives_an_older_removal(self):
        path = str(self.root / "missing.mkv")
        key = AUDITOR.cache_key(path)
        previous = {key: {"path": path, "mtime_ns": 10}}
        newer = {key: {"path": path, "mtime_ns": 20}}
        self.out.mkdir()
        self.cache.write_text(json.dumps(newer), encoding="utf-8")
        AUDITOR.save_cache(self.cache, previous, {}, {key})
        self.assertEqual(AUDITOR.load_cache(self.cache), newer)

    def test_migrates_once_and_writes_only_the_changed_key(self):
        self.out.mkdir()
        original = {"a": {"mtime_ns": 10, "name": "\u00e9"}, "b": {"mtime_ns": 20}}
        legacy = json.dumps(original).encode()
        self.cache.write_bytes(legacy)
        cache = AUDITOR.load_cache(self.cache)
        self.assertEqual(cache, original)
        changed = {"mtime_ns": 30, "name": "nieuw"}
        with patch.object(AUDITOR, "legacy_entries", side_effect=AssertionError("second migration")), \
                patch.object(AUDITOR, "encode_entry", wraps=AUDITOR.encode_entry) as encode:
            AUDITOR.save_cache(self.cache, cache, {"b": changed})
            encode.assert_called_once_with(changed)
            self.assertEqual(AUDITOR.load_cache(self.cache), {"a": original["a"], "b": changed})
        self.assertEqual(self.cache.read_bytes(), legacy)
        result = subprocess.run([sys.executable, "-B", str(MODULE_PATH), "--cache-path", str(self.cache),
                                 "--export-cache-json"], capture_output=True, check=True,
                                env={**os.environ, "PYTHONIOENCODING": "utf-8"})
        self.assertEqual(json.loads(result.stdout), cache)

    def test_incomplete_legacy_json_does_not_commit_an_empty_migration(self):
        self.out.mkdir()
        self.cache.write_text('{"a":', encoding="utf-8")
        with self.assertRaises(json.JSONDecodeError):
            AUDITOR.load_cache(self.cache)
        self.cache.write_text('{"a":{"mtime_ns":10}}', encoding="utf-8")
        self.assertEqual(AUDITOR.load_cache(self.cache), {"a": {"mtime_ns": 10}})

    def test_failed_batch_rolls_back_and_can_be_retried(self):
        cache = {}
        changes = {"a": {"mtime_ns": 10}, "b": {"mtime_ns": 20}}
        with patch.object(AUDITOR, "encode_entry", side_effect=['{}', OSError("interrupted")]):
            with self.assertRaises(OSError):
                AUDITOR.save_cache(self.cache, cache, changes)
        self.assertEqual(cache, {})
        self.assertEqual(AUDITOR.load_cache(self.cache), {})
        self.assertEqual(len(changes), 2)
        AUDITOR.save_cache(self.cache, cache, changes)
        self.assertEqual(changes, {})
        self.assertEqual(len(AUDITOR.load_cache(self.cache)), 2)

    def test_stale_writer_cannot_restore_a_deleted_record(self):
        old = {}
        AUDITOR.save_cache(self.cache, old, {"a": {"path": str(self.root / "gone.mkv"), "mtime_ns": 1}})
        AUDITOR.save_cache(self.cache, old.copy(), {}, {"a"})
        AUDITOR.save_cache(self.cache, old, {"a": {**old["a"], "deep_analyzed": True}})
        self.assertEqual(AUDITOR.load_cache(self.cache), {})

    def test_two_processes_merge_disjoint_keys_and_preserve_deep_results(self):
        script = """
import sys
from pathlib import Path
from library_quality_auditor import save_cache
key = sys.argv[2]
row = {"mtime_ns": 10, "size_bytes": 100, "deep_analyzed": key == "deep"}
if key == "deep":
    row["block_mean"] = 1.1
else:
    row.update(playback_metadata_version=1, codec="hevc")
save_cache(Path(sys.argv[1]), {}, {key: row, "shared": row})
"""
        workers = [subprocess.Popen([sys.executable, "-B", "-c", script, str(self.cache), key],
                                    cwd=MODULE_PATH.parent) for key in ("deep", "quick")]
        self.assertEqual([worker.wait(timeout=45) for worker in workers], [0, 0])
        rows = AUDITOR.load_cache(self.cache)
        self.assertEqual(set(rows), {"deep", "quick", "shared"})
        self.assertTrue(rows["shared"]["deep_analyzed"])
        self.assertEqual(rows["shared"]["block_mean"], 1.1)
        self.assertEqual(rows["shared"]["codec"], "hevc")

    def test_failed_json_write_preserves_previous_report(self):
        self.out.mkdir()
        self.report.write_text("[]", encoding="utf-8")
        with patch.object(AUDITOR.json, "dump", side_effect=OSError("interrupted")), self.assertRaises(OSError):
            AUDITOR.export_rows([], self.out)
        self.assertEqual(self.report.read_text(encoding="utf-8"), "[]")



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


def matroska_stream(kind: str, codec: str, *, bps: int = 0, **fields) -> dict:
    """A Matroska stream as ffprobe shows it: no bit_rate, only the statistics tags of whoever wrote them."""
    stream = {"index": 0, "codec_type": kind, "codec_name": codec, "disposition": {"default": 1}, **fields}
    if kind == "video":
        stream = {"width": 1920, "height": 1080, "avg_frame_rate": "24/1", "pix_fmt": "yuv420p10le", **stream}
    if bps:
        stream["tags"] = {"BPS": str(bps)}
    return stream


class BitrateEvidenceTests(unittest.TestCase):
    SIZE, DURATION = 2_151_861_729, 3594.24  # an AV1 encode on the live library: 4.79 Mb/s in total

    def probe(self, streams, size=SIZE, duration=DURATION, name="x.mkv", total=None):
        total = round(size * 8 / duration) if total is None else total
        answer = {"streams": streams, "format": {"format_name": "matroska,webm", "duration": str(duration), "bit_rate": str(total)}}
        with patch.object(AUDITOR, "run_json", return_value=answer), \
                patch.object(AUDITOR.os, "stat", return_value=types.SimpleNamespace(st_size=size, st_mtime_ns=5)):
            return AUDITOR.probe_file("ffprobe", f"/media/{name}", 5)

    def test_a_video_tag_above_the_whole_file_is_stale(self) -> None:
        result = self.probe([matroska_stream("video", "av1", bps=40_188_811),
                             matroska_stream("audio", "eac3", bit_rate="640000", channels=6)])
        self.assertEqual(result["total_bitrate_bps"], 4_789_578)
        self.assertEqual(result["video_bitrate_bps"], 4_789_578 - 640_000)
        self.assertEqual(result["video_bitrate_basis"], "derived")
        self.assertAlmostEqual(result["bppf"], 4_149_578 / (1920 * 1080 * 24), places=6)

    def test_a_stale_tag_just_below_the_whole_file_is_caught_by_the_copied_audio(self) -> None:
        # 4.6 Mb/s of video and 4.0 Mb/s of TrueHD do not fit in a file of 4.79 Mb/s.
        result = self.probe([matroska_stream("video", "av1", bps=4_600_000),
                             matroska_stream("audio", "truehd", bps=4_000_000, channels=8)])
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (789_578, "derived"))

    def test_correct_tags_stay_whatever_else_is_in_the_file(self) -> None:
        # Image subtitles are stored compressed, so their tags may add up to more than the file holds;
        # covers, fonts and audio without a tag only make the file larger than the tags.
        subtitles = [matroska_stream("subtitle", "hdmv_pgs_subtitle", bps=60_000) for _ in range(20)]
        result = self.probe([matroska_stream("video", "hevc", bps=4_100_000),
                             matroska_stream("audio", "eac3", bit_rate="640000", channels=6), *subtitles])
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (4_100_000, "statistics-tag"))
        result = self.probe([matroska_stream("video", "hevc", bps=2_000_000), matroska_stream("audio", "aac", channels=2),
                             matroska_stream("attachment", "ttf")])
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (2_000_000, "statistics-tag"))

    def test_a_re_encoded_audio_track_does_not_discredit_the_video_tag(self) -> None:
        result = self.probe([matroska_stream("video", "h264", bps=4_400_000),
                             matroska_stream("audio", "aac", bps=4_000_000, channels=6)])
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (4_400_000, "statistics-tag"))
        # The impossible AAC tag is not subtracted either when the video has to be derived.
        result = self.probe([matroska_stream("video", "av1", bps=40_000_000),
                             matroska_stream("audio", "aac", bps=4_000_000, channels=6)])
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (4_789_578, "total"))

    def test_audio_never_pushes_the_video_to_zero(self) -> None:
        result = self.probe([matroska_stream("video", "av1", bps=40_000_000),
                             matroska_stream("audio", "flac", bps=5_000_000, channels=8)])
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (4_789_578, "total"))

    def test_a_measured_stream_rate_is_used_unless_it_cannot_fit(self) -> None:
        result = self.probe([matroska_stream("video", "h264", bit_rate="4000000")], name="x.mp4")
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (4_000_000, "stream"))
        # An MPEG-2 header states the maximum of the format, not what the file contains.
        result = self.probe([matroska_stream("video", "mpeg2video", bit_rate="9800000"),
                             matroska_stream("audio", "ac3", bit_rate="448000", channels=6)])
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (4_341_578, "derived"))

    def test_a_short_video_track_is_compared_over_its_own_length(self) -> None:
        # Half an hour of video in a file with an hour of audio: 8 Mb/s of video fits although the file averages 4.79.
        result = self.probe([matroska_stream("video", "h264", bit_rate="8000000", duration="1797.12")], name="x.mp4")
        self.assertEqual((result["video_bitrate_bps"], result["video_bitrate_basis"]), (8_000_000, "stream"))


def cached_entry(path: pathlib.Path, **fields) -> dict:
    """An entry as the previous auditor stored it for the file on disk."""
    stat = path.stat()
    entry = {"audit_version": "1.6.0", "playback_metadata_version": 1, "path": str(path), "name": path.name,
             "size_bytes": stat.st_size, "mtime_ns": stat.st_mtime_ns, "generation_stale": False,
             "source_fingerprint": AUDITOR.source_fingerprint(stat.st_size, stat.st_mtime_ns),
             "codec": "av1", "container": "matroska,webm", "width": 1920, "height": 1080, "fps": 24.0, "bit_depth": 10, "hdr_type": "SDR",
             "source_tier": "WEB-DL", "source_tier_penalty": 3, "source_tier_priority": 3, "max_audio_channels": 6,
             "audio_streams": 1, "default_audio_codec": "eac3", "default_audio_bitrate_bps": 0, "interlaced_hint": False,
             "deep_analyzed": False, "block_mean": None, "blur_mean": None, "probe_error": "", **fields}
    entry.setdefault("video_bitrate_basis", None)
    if entry["video_bitrate_basis"] is None:
        del entry["video_bitrate_basis"]
    AUDITOR.score_result(entry)
    return entry


class ScanTestCase(unittest.TestCase):
    """Runs the whole audit against files, a cache and a clock in a temporary directory."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = pathlib.Path(directory.name).resolve()
        self.out = self.root / "out"
        self.cache = self.out / "audit-cache.json"
        self.media = self.root / "media"
        self.media.mkdir()
        self.now = 1_800_000_000

    def file(self, name: str, size: int = 1000) -> pathlib.Path:
        path = self.media / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as handle:
            handle.truncate(size)
        return path

    def store(self, *entries: dict) -> None:
        AUDITOR.save_cache(self.cache, {}, {AUDITOR.cache_key(entry["path"]): entry for entry in entries})

    def cached(self, path) -> dict:
        return AUDITOR.load_cache(self.cache)[AUDITOR.cache_key(str(path))]

    def report(self) -> dict:
        rows = json.loads((self.out / "library-quality-audit.json").read_text(encoding="utf-8"))
        return {row["name"]: row for row in rows}

    def scan(self, *args, paths=None, probe=None, deep=None, expect=0) -> tuple[list[str], list[str]]:
        """Returns the names that were probed and the names that were deep-scanned."""
        if paths is None:
            paths = sorted(self.media.rglob("*.mkv"))
        listing = self.root / "list.txt"
        listing.write_text("\n".join(str(path) for path in paths) + "\n", encoding="utf-8")
        deep_calls: list[str] = []

        def fresh(_, path, timeout):
            result = cached_entry(pathlib.Path(path), video_bitrate_bps=5000, total_bitrate_bps=6000, equivalent_h264_bppf=0.1,
                                  video_bitrate_basis="stream")
            return {**result, **(probe(pathlib.Path(path)) if probe else {})}

        def ffmpeg(command, **_):
            path = pathlib.Path(command[command.index("-i") + 1])
            if not deep_calls or deep_calls[-1] != path.name:
                deep_calls.append(path.name)
            outcome = deep(path) if deep else "block mean: 1.01\nblur mean: 5.0\n"
            if isinstance(outcome, Exception):
                raise outcome
            return subprocess.CompletedProcess(command, 0, stderr=outcome)

        argv = ["audit", "--output-dir", str(self.out), "--file-list", str(listing), *args]
        with patch.object(AUDITOR.sys, "argv", argv), patch.object(AUDITOR, "probe_file", side_effect=fresh) as probes, \
                patch.object(AUDITOR.subprocess, "run", side_effect=ffmpeg), \
                patch.object(AUDITOR.time, "time", side_effect=lambda: self.now):
            self.assertEqual(AUDITOR.main(), expect)
        return sorted(pathlib.Path(call.args[1]).name for call in probes.call_args_list), deep_calls


class CachedBitrateHealingTests(ScanTestCase):
    def test_a_stale_cached_bitrate_heals_once_without_reading_the_file(self) -> None:
        size, duration = 1_000_000, 100.0  # 80 kb/s in total
        stale = [cached_entry(self.file(f"stale-{index}.mkv", size), duration_seconds=duration, total_bitrate_bps=80_000,
                              video_bitrate_bps=600_000 + index, default_audio_bitrate_bps=20_000, equivalent_h264_bppf=0.5, bppf=0.3)
                 for index in range(8)]
        good = cached_entry(self.file("good.mkv", size), duration_seconds=duration, total_bitrate_bps=80_000,
                            video_bitrate_bps=60_000, default_audio_bitrate_bps=20_000, equivalent_h264_bppf=0.002170, bppf=0.001206)
        self.store(*stale, good)

        probed, _ = self.scan()

        self.assertEqual(probed, [])
        healed = self.report()["stale-3.mkv"]
        self.assertEqual((healed["video_bitrate_bps"], healed["video_bitrate_basis"]), (60_000, "derived"))
        self.assertAlmostEqual(healed["bppf"], 60_000 / (1920 * 1080 * 24), places=6)
        self.assertAlmostEqual(healed["equivalent_h264_bppf"], healed["bppf"] * 1.8, places=5)
        self.assertLess(healed["quality_score"], stale[3]["quality_score"])
        self.assertEqual(healed["av1_cohort_size"], 9)
        self.assertEqual(self.report()["good.mkv"]["video_bitrate_bps"], 60_000)
        self.assertEqual(self.report()["good.mkv"]["video_bitrate_basis"], "cached")
        self.assertEqual(self.cached(self.media / "stale-3.mkv"), healed)

        with patch.object(AUDITOR, "encode_entry", side_effect=AssertionError("the second run wrote to the cache")):
            before = (self.out / "library-quality-audit.json").read_bytes()
            self.assertEqual(self.scan(), ([], []))
            self.assertEqual((self.out / "library-quality-audit.json").read_bytes(), before)

    def test_healing_keeps_deep_evidence_and_error_rows(self) -> None:
        path = self.file("deep.mkv", 1_000_000)
        entry = cached_entry(path, duration_seconds=100.0, total_bitrate_bps=80_000, video_bitrate_bps=900_000,
                             deep_analyzed=True, block_mean=1.02, blur_mean=4.0, deep_error="")
        self.store(entry)
        self.scan()
        healed = self.cached(path)
        self.assertEqual((healed["block_mean"], healed["deep_analyzed"]), (1.02, True))
        self.assertEqual((healed["video_bitrate_bps"], healed["video_bitrate_basis"]), (80_000, "total"))
        broken = {"path": "x", "probe_error": "moov atom not found"}
        self.assertFalse(AUDITOR.heal_cached_entry(broken))
        self.assertEqual(broken, {"path": "x", "probe_error": "moov atom not found"})


HOUR = 3600
DAY = 24 * HOUR
FRAMES = "block mean: 1.01\nblur mean: 5.0\n"


class DeepSampleTests(unittest.TestCase):
    def measure(self, *samples, **fields) -> dict:
        """Each sample is ffmpeg's stderr, an exit code or an exception."""
        def ffmpeg(command, **_):
            sample = next(outcomes)
            if isinstance(sample, Exception):
                raise sample
            return subprocess.CompletedProcess(command, sample if isinstance(sample, int) else 0, stderr=sample if isinstance(sample, str) else "")
        outcomes = iter(samples)
        result = {"path": "/media/a.mkv", "name": "a.mkv", "codec": "av1", "duration_seconds": 100.0, "deep_analyzed": False,
                  "block_mean": None, "blur_mean": None, "probe_error": "", **fields}
        with patch.object(AUDITOR.subprocess, "run", side_effect=ffmpeg), patch.object(AUDITOR.time, "time", return_value=1000.0):
            AUDITOR.deep_measure("ffmpeg", result, len(samples), 2.0, 5)
        AUDITOR.assess_av1_health(result)
        return result

    def test_samples_without_a_decoded_frame_are_a_failed_measurement(self) -> None:
        result = self.measure("", "", "")
        self.assertEqual(result["av1_health_status"], "technical-failure")
        self.assertIn("geen beelden", result["deep_error"])
        # One empty sample out of three also means that this part of the file gave no picture.
        self.assertEqual(self.measure(FRAMES, "", FRAMES)["av1_health_status"], "technical-failure")

    def test_a_flat_picture_was_decoded_but_an_analysis_of_only_flat_pictures_is_no_evidence(self) -> None:
        flat = "block mean: nan\nblur mean: nan\n"
        self.assertEqual(self.measure(FRAMES, flat, FRAMES)["av1_health_status"], "no-anomalies")
        self.assertEqual(self.measure(flat, flat, flat)["av1_health_status"], "technical-failure")

    def test_an_older_empty_result_is_never_healthy(self) -> None:
        result = {"codec": "av1", "deep_analyzed": True, "deep_error": "", "block_mean": None, "blur_mean": None}
        AUDITOR.assess_av1_health(result)
        self.assertEqual(result["av1_health_status"], "technical-failure")

    def test_a_failure_is_visible_for_every_codec_and_does_not_change_the_score(self) -> None:
        healthy = self.measure(FRAMES, FRAMES, codec="hevc")
        failed = self.measure(FRAMES, subprocess.TimeoutExpired("ffmpeg", 5), codec="hevc")
        self.assertIn("Beeldsteekproef mislukt", failed["reasons"])
        self.assertIn("timeout", failed["reasons"])
        self.assertNotIn("Beeldsteekproef mislukt", healthy["reasons"])
        self.assertEqual(failed["redownload_priority"], healthy["redownload_priority"])

    def test_a_failed_retry_keeps_the_values_that_were_measured_before(self) -> None:
        first = self.measure(FRAMES, 1)
        self.assertEqual((first["deep_attempts"], first["block_mean"]), (1, 1.01))
        second = self.measure(1, 1, **{key: first[key] for key in ("deep_analyzed", "deep_attempts", "deep_error", "block_mean", "blur_mean")})
        self.assertEqual((second["deep_attempts"], second["block_mean"], second["blur_mean"]), (2, 1.01, 5.0))
        self.assertNotEqual(second["deep_error"], "")


class DeepRetryTests(ScanTestCase):
    TIMEOUT = subprocess.TimeoutExpired("ffmpeg", 300)

    def deep(self, outcome, *args):
        _, calls = self.scan("--deep", "--deep-min-priority", "0", "--sample-count", "1", *args, deep=lambda path: outcome)
        return calls

    def test_a_timeout_is_retried_later_and_then_succeeds(self) -> None:
        path = self.file("a.mkv")
        self.assertEqual(self.deep(self.TIMEOUT), ["a.mkv"])
        self.assertIn("timeout", self.cached(path)["deep_error"])
        self.assertEqual(self.deep(self.TIMEOUT), [])  # not in every deep run
        self.now += 7 * HOUR
        self.assertEqual(self.deep(FRAMES), ["a.mkv"])
        self.assertEqual((self.cached(path)["deep_error"], self.cached(path)["block_mean"]), ("", 1.01))
        self.now += 365 * DAY
        self.assertEqual(self.deep(FRAMES), [])

    def test_a_broken_file_costs_four_attempts_in_the_first_month(self) -> None:
        self.file("a.mkv")
        attempts = 0
        for _ in range(30):
            attempts += len(self.deep(self.TIMEOUT))
            self.now += DAY
        self.assertEqual(attempts, 4)

    def test_retries_do_not_crowd_out_files_that_were_never_measured(self) -> None:
        self.store(*(cached_entry(self.file(f"old-{index}.mkv"), codec="hevc", deep_analyzed=True, deep_error="sample 1.0s: timeout")
                     for index in range(6)))
        self.file("new.mkv")
        calls = self.deep(FRAMES, "--deep-priority-limit", "1", "--deep-retry-limit", "2")
        self.assertEqual(calls[0], "new.mkv")
        self.assertEqual(len(calls), 3)
        self.assertEqual(len(self.deep(FRAMES, "--deep-retry-limit", "0")), 4)

    def test_cached_empty_measurements_are_measured_again(self) -> None:
        path = self.file("a.mkv")
        self.store(cached_entry(path, deep_analyzed=True, deep_error="", video_bitrate_basis="cached"))
        self.scan()
        self.assertEqual(self.report()["a.mkv"]["av1_health_status"], "technical-failure")
        self.assertEqual(self.deep(FRAMES, "--av1-health"), ["a.mkv"])
        self.assertEqual(self.report()["a.mkv"]["av1_health_status"], "no-anomalies")

    def test_a_quick_run_with_an_older_view_cannot_undo_a_successful_retry(self) -> None:
        entry = cached_entry(self.file("a.mkv"), deep_analyzed=True, deep_attempts=1, deep_error="sample 1.0s: timeout")
        retried = {**entry, "deep_attempts": 2, "deep_error": "", "block_mean": 1.0, "blur_mean": 3.0}
        merged = AUDITOR.merge_cache_entries(retried, {**entry, "av1_cohort_size": 9})
        self.assertEqual((merged["deep_error"], merged["block_mean"], merged["av1_cohort_size"]), ("", 1.0, 9))
        self.assertNotIn("Beeldsteekproef", merged["reasons"])
        self.assertEqual(AUDITOR.merge_cache_entries(entry, retried)["deep_error"], "")


def failing(message: str = "Input/output error"):
    def probe(path):
        raise RuntimeError(message)
    return probe


class ProbeRetryTests(ScanTestCase):
    def test_a_failed_probe_is_an_error_row_that_is_retried_with_a_growing_pause(self) -> None:
        path = self.file("a.mkv")
        self.assertEqual(self.scan(probe=failing())[0], ["a.mkv"])
        self.assertIn("Input/output error", self.report()["a.mkv"]["probe_error"])
        self.assertEqual(self.scan(probe=failing())[0], [])  # not in every run
        self.assertIn("Input/output error", self.report()["a.mkv"]["probe_error"])
        attempts = 0
        for _ in range(28):
            attempts += len(self.scan(probe=failing())[0])
            self.now += DAY
        self.assertLessEqual(attempts, 7)
        self.now += 7 * DAY
        self.assertEqual(self.scan()[0], ["a.mkv"])
        self.assertEqual(self.cached(path)["probe_error"], "")
        self.assertEqual(self.scan()[0], [])

    def test_a_changed_file_is_probed_at_once(self) -> None:
        self.file("a.mkv")
        self.scan(probe=failing())
        self.file("a.mkv", 2000)
        self.assertEqual(self.scan()[0], ["a.mkv"])

    def test_a_failed_refresh_keeps_the_good_result(self) -> None:
        path = self.file("a.mkv")
        good = cached_entry(path, video_bitrate_bps=7000, video_bitrate_basis="stream", deep_analyzed=True, block_mean=1.0, blur_mean=2.0)
        self.store(good)
        self.assertEqual(self.scan("--refresh", probe=failing("timed out"))[0], ["a.mkv"])
        for row in (self.report()["a.mkv"], self.cached(path)):
            self.assertEqual((row["probe_error"], row["video_bitrate_bps"], row["block_mean"]), ("", 7000, 1.0))
        self.assertEqual(self.scan()[0], [])

    def test_a_result_that_lacks_newer_fields_survives_a_failed_probe_and_is_not_retried_every_run(self) -> None:
        path = self.file("a.mkv")
        old = cached_entry(path, video_bitrate_bps=7000)
        del old["playback_metadata_version"]
        self.store(old)
        self.assertEqual(self.scan(probe=failing())[0], ["a.mkv"])
        self.assertEqual((self.report()["a.mkv"]["probe_error"], self.report()["a.mkv"]["video_bitrate_bps"]), ("", 7000))
        self.assertEqual(self.scan(probe=failing())[0], [])
        self.now += HOUR
        self.assertEqual(self.scan()[0], ["a.mkv"])
        self.assertEqual(self.cached(path)["playback_metadata_version"], 1)

    def test_an_error_that_overwrote_a_good_result_is_repaired(self) -> None:
        # What the previous version left behind: a good result with an error on top, seen as valid for ever.
        path = self.file("a.mkv")
        self.store(cached_entry(path, probe_error="timed out", deep_analyzed=True, block_mean=1.0, blur_mean=2.0))
        self.assertEqual(self.scan()[0], ["a.mkv"])
        for row in (self.report()["a.mkv"], self.cached(path)):
            self.assertEqual((row["probe_error"], row["deep_analyzed"], row["block_mean"]), ("", True, 1.0))

    def test_an_error_of_another_scan_does_not_replace_a_good_result(self) -> None:
        good = cached_entry(self.file("a.mkv"))
        error = AUDITOR.error_result(good["path"], RuntimeError("timed out"))
        self.assertIs(AUDITOR.merge_cache_entries(good, error), good)
        self.assertEqual(AUDITOR.merge_cache_entries(error, good)["probe_error"], "")
        gone = {**good, "generation_stale": True, "probe_error": "changed"}
        self.assertIs(AUDITOR.merge_cache_entries(good, gone), good)

    def test_a_refresh_with_deep_measures_again(self) -> None:
        path = self.file("a.mkv")
        self.store(cached_entry(path, deep_analyzed=True, deep_attempts=3, block_mean=1.5, blur_mean=2.0))
        _, deep = self.scan("--refresh", "--deep", "--deep-min-priority", "0")
        self.assertEqual(deep, ["a.mkv"])
        self.assertEqual((self.cached(path)["block_mean"], self.cached(path)["deep_attempts"]), (1.01, 4))


class HdrFrameProbeTests(ScanTestCase):
    VIDEO = matroska_stream("video", "hevc", bps=4_000_000, color_transfer="smpte2084", color_primaries="bt2020")
    MASTERING = {"frames": [{"side_data_list": [{"side_data_type": "Mastering display metadata"}, {"side_data_type": "Content light level metadata"}]}]}

    def probe(self, frame) -> dict:
        def run_json(command, timeout):
            if "-show_frames" not in command:
                return {"streams": [self.VIDEO], "format": {"format_name": "matroska,webm", "duration": "100", "bit_rate": "5000000"}}
            if isinstance(frame, Exception):
                raise frame
            return frame
        with patch.object(AUDITOR, "run_json", side_effect=run_json), \
                patch.object(AUDITOR.os, "stat", return_value=types.SimpleNamespace(st_size=62_500_000, st_mtime_ns=5)):
            return AUDITOR.probe_file("ffprobe", "/media/Film.2020.WEB-DL.mkv", 5)

    def test_a_failed_frame_probe_is_incomplete_and_not_an_answer(self) -> None:
        complete = self.probe(self.MASTERING)
        self.assertEqual((complete["hdr_metadata_complete"], complete["hdr_mastering_metadata"]), (True, True))
        absent = self.probe({"frames": [{"side_data_list": []}]})
        self.assertEqual((absent["hdr_metadata_complete"], absent["hdr_mastering_metadata"]), (True, False))
        self.assertIn("zonder gedetecteerde mastering", absent["reasons"])
        for failure in (RuntimeError("timed out"), {"frames": []}):
            with self.subTest(failure=failure):
                failed = self.probe(failure)
                self.assertEqual((failed["hdr_metadata_complete"], failed["hdr_mastering_metadata"]), (False, None))
                self.assertNotIn("zonder gedetecteerde mastering", failed["reasons"])
                self.assertIn("HDR-metadata", failed["reasons"])
                self.assertEqual(failed["quality_score"], complete["quality_score"])

    def test_incomplete_hdr_metadata_is_read_again_later_and_keeps_deep_evidence(self) -> None:
        path = self.file("a.mkv")
        incomplete = {"hdr_type": "HDR10", "hdr_metadata_complete": False, "hdr_mastering_metadata": None}
        self.assertEqual(self.scan(probe=lambda _: incomplete)[0], ["a.mkv"])
        self.assertEqual(self.scan("--deep", "--deep-min-priority", "0")[0], [])
        self.now += HOUR
        self.assertEqual(self.scan(probe=lambda _: {**incomplete, "hdr_metadata_complete": True, "hdr_mastering_metadata": True})[0], ["a.mkv"])
        for row in (self.report()["a.mkv"], self.cached(path)):
            self.assertEqual((row["hdr_mastering_metadata"], row["deep_analyzed"], row["block_mean"]), (True, True, 1.01))
        self.now += 365 * DAY
        self.assertEqual(self.scan()[0], [])


class UnavailableFilesTests(ScanTestCase):
    def output(self, *args, **kwargs) -> str:
        captured = io.StringIO()
        with contextlib.redirect_stdout(captured), contextlib.redirect_stderr(captured):
            self.scan(*args, **kwargs)
        return captured.getvalue()

    def unreadable(self, *paths, after: int = 0):
        """These paths give an I/O error, from their nth stat on."""
        real, seen = os.stat, {}

        def stat(path, *args, **kwargs):
            if str(path) in {str(item) for item in paths}:
                seen[str(path)] = seen.get(str(path), 0) + 1
                if seen[str(path)] > after:
                    raise OSError(errno.EIO, "Input/output error", str(path))
            return real(path, *args, **kwargs)
        return patch.object(AUDITOR.os, "stat", side_effect=stat)

    def test_an_unreadable_file_keeps_its_last_evidence_and_is_counted(self) -> None:
        paths = [self.file(f"{index}.mkv") for index in range(3)]
        self.scan()
        before = self.cached(paths[0])
        with self.unreadable(paths[0]):
            text = self.output(paths=paths)
        self.assertIn("1 of 3 listed file(s) could not be read (0 deleted, 1 unavailable", text)
        row = self.report()["0.mkv"]
        self.assertEqual((row["file_unavailable"], row["video_bitrate_bps"], row["probe_error"]), (True, 5000, ""))
        self.assertEqual(self.cached(paths[0]), before)
        self.scan(paths=paths)
        self.assertNotIn("file_unavailable", self.report()["0.mkv"])

    def test_a_few_deleted_files_are_normal(self) -> None:
        paths = [self.file(f"{index}.mkv") for index in range(3)]
        self.scan()
        paths[0].unlink()
        text = self.output(paths=paths)
        self.assertIn("1 of 3 listed file(s) could not be read (1 deleted, 0 unavailable", text)
        self.assertEqual(sorted(self.report()), ["1.mkv", "2.mkv"])

    def test_a_missing_mount_fails_the_run_and_keeps_report_and_cache(self) -> None:
        paths = [self.file(f"show/{index}.mkv") for index in range(40)]
        self.scan()
        report = (self.out / "library-quality-audit.json").read_bytes()
        cache = AUDITOR.load_cache(self.cache)
        for path in paths[:12]:
            path.unlink()
        self.assertIn("not published", self.output(paths=paths, expect=3))
        self.assertEqual((self.out / "library-quality-audit.json").read_bytes(), report)
        self.assertEqual(AUDITOR.load_cache(self.cache), cache)
        shutil.rmtree(self.media)
        self.assertIn("40 of 40 listed file(s) could not be read (0 deleted, 40 unavailable", self.output(paths=paths, expect=3))

    def test_a_mount_that_disappears_during_the_run_fails_it_too(self) -> None:
        paths = [self.file(f"{index}.mkv") for index in range(12)]
        self.scan()
        cache = AUDITOR.load_cache(self.cache)
        with self.unreadable(*paths, after=1):
            self.output(paths=paths, expect=3)
        self.assertEqual(AUDITOR.load_cache(self.cache), cache)


class RunLockTests(ScanTestCase):
    def test_a_second_audit_in_the_same_directory_stops_without_touching_anything(self) -> None:
        # A container process outlives a killed `docker exec`; only a lock it holds itself can show that.
        self.file("a.mkv")

        def flock(_, operation):
            if operation & 4:
                raise BlockingIOError(errno.EAGAIN, "busy")
        busy = types.SimpleNamespace(LOCK_EX=2, LOCK_NB=4, LOCK_UN=8, flock=flock)
        with patch.object(AUDITOR, "fcntl", busy):
            self.assertEqual(self.scan(expect=75)[0], [])
        self.assertFalse((self.out / "library-quality-audit.json").exists())


STUBS = {
    "flock": '[ "$1" != -n ] || [ ! -e "$STUB/locked" ]',
    "sqlite3": "echo /Films/a.mkv",
    "chown": 'for last; do :; done; case "$last" in *"${STUB_CHOWN_FAILS:-no such file}"*) exit 1 ;; esac',
    "docker": """echo "$*" >> "$STUB/docker.log"
[ "${STUB_DOCKER_EXIT:-0}" -eq 0 ] || exit "$STUB_DOCKER_EXIT"
[ ! -e "$STUB/after-audit" ] || mv "$STUB/after-audit" "$STUB/df.txt"
cp "$STUB"/reports/* "$MEDIA_FIDELITY_AUDIT_DIR"/$STUB_MODE/""",
    # A path that is not a mount point shows the filesystem that holds it, as the real df does.
    "df": """[ ! -e "$STUB/df-hangs" ] || exit 124
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
shift
for path; do
  free=5 mount=/
  while read -r name number; do [ "$name" != "${path##*/}" ] || { free=$number mount=$path; }; done < "$STUB/df.txt"
  echo "/dev/md1 9999999 1 $free 1% $mount"
done""",
}
REPORTS = ("library-quality-audit.json", "library-quality-audit.csv", "redownload-candidates.csv", "library-quality-audit.html")


@unittest.skipUnless(shutil.which("sh"), "needs a POSIX shell")
class ScheduledRunnerTests(unittest.TestCase):
    """Runs the real script against a fake tree, with stubs for what only the server has."""

    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = pathlib.Path(directory.name).resolve()
        for name in ("bin", "reports", "mnt/ssd", "mnt/disk1", "mnt/disk2", "mnt/disk10", "mnt/disk3", "mnt/disks", "mnt/user"):
            (self.root / name).mkdir(parents=True)
        for name, body in STUBS.items():
            path = self.root / "bin" / name
            path.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8", newline="\n")
            path.chmod(0o755)
        (self.root / "db").write_text("")
        (self.root / "df.txt").write_text("ssd 1000\ndisk1 200\ndisk2 300\ndisk10 400\n", newline="\n")
        self.audit, self.dashboard = self.root / "audit", self.root / "dashboard"
        self.snapshot = self.dashboard / "storage-allocation.json"
        self.reports("one")

    def reports(self, version: str) -> None:
        for name in REPORTS:
            (self.root / "reports" / name).write_text(f"{name} {version}")

    def share(self, *lines: str, newline: str = "\n") -> None:
        (self.root / "Media.cfg").write_text("".join(f"{line}\n" for line in lines), newline=newline)

    def run_script(self, mode: str = "quick", expect: int = 0, **env: str) -> subprocess.CompletedProcess:
        env = {**os.environ, "PATH": f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}", "STUB": self.root.as_posix(), "STUB_MODE": mode,
               "MEDIA_FIDELITY_DATABASE": (self.root / "db").as_posix(), "MEDIA_FIDELITY_AUDIT_DIR": self.audit.as_posix(),
               "MEDIA_FIDELITY_DASHBOARD_DIR": self.dashboard.as_posix(), "MEDIA_FIDELITY_SHARE_CONFIG": (self.root / "Media.cfg").as_posix(),
               "MEDIA_FIDELITY_DISK_ROOT": (self.root / "mnt").as_posix(), **env}
        result = subprocess.run(["sh", str(RUNNER_PATH), mode], env=env, capture_output=True, text=True, timeout=300)
        self.assertEqual(result.returncode, expect, result.stderr)
        return result

    def published(self) -> set[str]:
        return {(self.dashboard / name).read_text().removeprefix(f"{name} ") for name in REPORTS}

    def status(self, mode: str = "quick") -> str:
        return (self.audit / f"tracked-{mode}-audit.status").read_text().strip()

    def marker(self, text: str) -> None:
        (self.dashboard / ".published-start-epoch").write_text(text, newline="\n")

    def test_publishing_from_the_first_run_to_a_crash_and_back(self) -> None:
        self.share('shareUseCache="no"', 'shareInclude="disk1"')
        self.audit.mkdir()
        self.dashboard.mkdir()
        # The process id of an earlier run now belongs to something else, and its marker is empty.
        holder = subprocess.Popen(["sh", "-c", "echo $$; exec sleep 60"], stdout=subprocess.PIPE, text=True)
        self.addCleanup(holder.stdout.close)
        self.addCleanup(holder.wait)
        self.addCleanup(holder.kill)
        (self.audit / "tracked-quick-audit.pid").write_text(holder.stdout.readline())
        self.marker("")
        (self.root / "after-audit").write_text("disk1 7\n", newline="\n")
        self.run_script()
        self.assertEqual((self.published(), self.status()), ({"one"}, "completed"))
        self.assertRegex((self.dashboard / ".published-start-epoch").read_text(), r"^\d{10}\n$")
        # The free space is measured again when publishing.
        self.assertEqual(self.measured()["disks"], [{"name": "disk1", "availableBytes": 7168}])
        # Stopping `docker exec` does not stop the audit, so the limit also holds inside the container.
        self.assertIn("exec tdarr_node timeout -k 60 7200 nice -n 15 python3", (self.root / "docker.log").read_text())
        self.assertIn('timeout -k 60 "$((TIME_LIMIT + 300))" docker exec', RUNNER_PATH.read_text(encoding="utf-8"))

        # The HTML view carries its own time: it differs in every run and follows the JSON report.
        (self.root / "reports" / REPORTS[3]).write_text(f"{REPORTS[3]} later")
        os.utime(self.dashboard / REPORTS[0], (1, 1))
        self.marker("garbage\n")
        self.run_script()
        self.assertEqual(self.published(), {"one"})
        self.assertGreater((self.dashboard / REPORTS[0]).stat().st_mtime, 1)

        # A crash after the JSON report leaves an old HTML view next to it; the next run repairs that.
        self.reports("two")
        self.marker("9" * 30)
        self.run_script("deep", expect=1, STUB_CHOWN_FAILS="audit.html")
        self.assertEqual((self.published(), self.status("deep")), ({"one", "two"}, "failed"))
        self.marker("4102444800\n")  # from a clock that ran ahead
        self.run_script("deep")
        self.assertEqual((self.published(), self.status("deep")), ({"two"}, "completed"))
        self.assertIn("exec tdarr_node timeout -k 60 21600 nice", (self.root / "docker.log").read_text())

    def test_an_older_run_does_not_replace_a_newer_report_and_a_failed_measurement_does_not_fail_it(self) -> None:
        self.share('shareUseCache="no"')
        self.dashboard.mkdir()
        self.snapshot.write_text("earlier")
        for name in REPORTS:
            (self.dashboard / name).write_text(f"{name} newer")
        docker = self.root / "bin" / "docker"
        docker.write_text(docker.read_text() + '\necho "$(($(date +%s) + 1))" > "$MEDIA_FIDELITY_DASHBOARD_DIR/.published-start-epoch"\nsleep 2\n', newline="\n")
        self.assertIn("opslagmeting", self.run_script(STUB_CHOWN_FAILS="storage-allocation").stderr)
        self.assertEqual((self.published(), self.status()), ({"newer"}, "completed"))
        self.assertEqual(self.snapshot.read_text(), "earlier")
        self.assertEqual(list(self.dashboard.glob("storage-allocation.json.*")), [])

    def test_a_stopped_run_fails_with_its_reason_and_leaves_the_report(self) -> None:
        self.share('shareUseCache="no"')
        self.dashboard.mkdir()
        for name in REPORTS:
            (self.dashboard / name).write_text(f"{name} newer")
        for code, text in (("124", "tijdslimiet"), ("75", "eerdere audit")):
            with self.subTest(code=code):
                self.assertIn(text, self.run_script(expect=1, STUB_DOCKER_EXIT=code).stderr)
                self.assertEqual((self.published(), self.status()), ({"newer"}, "failed"))
        self.measured()

    def test_refuses_a_time_limit_that_is_none(self) -> None:
        self.assertIn("TIME_LIMIT", self.run_script(expect=2, MEDIA_FIDELITY_AUDIT_TIME_LIMIT="0").stderr)

    # --- storage-allocation.json: written before the lock, so a run that is skipped shows all of it -------

    def measured(self) -> dict:
        data = json.loads(self.snapshot.read_text(encoding="utf-8"))
        self.assertIsNotNone(datetime.datetime.fromisoformat(data.pop("measuredAt")).tzinfo)
        self.assertEqual(list(self.dashboard.glob("storage-allocation.json.*")), [])
        return data

    def skipped_run(self) -> str:
        (self.root / "locked").touch()
        result = self.run_script()
        self.assertIn("overgeslagen", result.stdout)
        self.assertFalse((self.root / "docker.log").exists())
        return result.stderr

    def test_a_skipped_run_still_writes_the_storage_snapshot(self) -> None:
        self.share("# Generated by Unraid", 'shareFloor="50"', 'shareUseCache="yes"', 'shareCachePool="ssd"', 'shareInclude=""', 'shareExclude=""', newline="\r\n")
        self.skipped_run()
        self.assertEqual(self.measured(), {
            "version": 1, "share": "Media", "floorBytes": 51_200, "pool": {"name": "ssd", "availableBytes": 1_024_000},
            "disks": [{"name": "disk1", "availableBytes": 204_800}, {"name": "disk2", "availableBytes": 307_200}, {"name": "disk10", "availableBytes": 409_600}],
        })

    def test_the_snapshot_follows_the_share_settings(self) -> None:
        cases = (
            (('shareUseCache="no"', 'shareCachePool="ssd"', 'shareInclude="disk1,disk10,disk3"'), 0, None, ["disk1", "disk10"]),
            (('shareUseCache="prefer"', 'shareCachePool="ssd"', 'shareExclude="disk1, disk2"'), 0, "ssd", ["disk10"]),
            (('shareUseCache="only"', 'shareCachePool="ssd"', 'shareFloor="7"'), 7168, "ssd", []),
            # Data, not a script; and a pool that is not mounted is no pool.
            (('shareUseCache="yes"', 'shareCachePool="$(touch $STUB/pwned)"', 'touch "$STUB/pwned"', 'shareInclude="disk2"'), 0, None, ["disk2"]),
        )
        for lines, floor, pool, disks in cases:
            with self.subTest(lines=lines):
                self.share(*lines)
                self.skipped_run()
                data = self.measured()
                self.assertEqual((data["floorBytes"], (data["pool"] or {}).get("name"), [disk["name"] for disk in data["disks"]]), (floor, pool, disks))
        self.assertFalse((self.root / "pwned").exists())

    def test_what_cannot_be_measured_is_not_written(self) -> None:
        self.dashboard.mkdir()
        self.snapshot.write_text("earlier")
        self.assertNotIn("opslagmeting", self.skipped_run())  # no share configuration: not an Unraid server
        self.share('shareUseCache="no"', 'shareFloor="10%"')
        self.assertIn("opslagmeting", self.skipped_run())
        self.share('shareUseCache="no"')
        (self.root / "df-hangs").touch()
        self.assertIn("opslagmeting", self.skipped_run())
        self.assertEqual(self.snapshot.read_text(), "earlier")


if __name__ == "__main__":
    unittest.main()
