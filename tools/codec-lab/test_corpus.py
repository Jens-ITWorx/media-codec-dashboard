import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from av2 import prepare_decoded
from corpus import capture, ensure_sample, load_manifest, select_samples, validate_frames


class CorpusTest(unittest.TestCase):
    def setUp(self):
        self.manifest = load_manifest()
        self.sample = select_samples(self.manifest, ["four-people"])[0]

    def test_manifest_covers_the_reviewed_sources_and_pins_distinct_profiles(self):
        self.assertEqual(len(self.manifest["samples"]), 7)
        for sample in self.manifest["samples"]:
            baseline, smoke = (sample["segments"][name] for name in ("baseline", "smoke"))
            self.assertEqual(baseline["startFrame"], smoke["startFrame"])
            self.assertEqual(baseline["frameCount"], 65)
            self.assertEqual(smoke["frameCount"], 8)
            self.assertNotEqual(baseline["sha256"], smoke["sha256"])

    def test_capture_refuses_to_fetch_unreviewed_source_or_license(self):
        segment = self.sample["segments"]["smoke"]
        with patch("corpus.subprocess.run") as curl:
            for change in (
                {"sourceUri": "https://example.com/other.y4m"},
                {"license": "proprietary"},
            ):
                with self.assertRaisesRegex(ValueError, "reviewed provenance"):
                    capture({**self.sample, **change}, segment, io.BytesIO())
            curl.assert_not_called()

    def test_capture_requires_a_response_starting_at_the_requested_byte(self):
        result = subprocess.CompletedProcess([], 0, '206 {"content-range":["bytes 50-80/100"]}', "")
        with patch("corpus.subprocess.run", return_value=result):
            with self.assertRaisesRegex(ValueError, "wrong byte range"):
                capture(self.sample, self.sample["segments"]["smoke"], io.BytesIO())

    def test_cached_bytes_with_wrong_hash_are_not_reused_or_overwritten(self):
        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary)
            segment = self.sample["segments"]["smoke"]
            target = cache / "smoke" / f"{self.sample['id']}-{segment['sha256']}.y4m"
            target.parent.mkdir()
            target.write_bytes(b"wrong")
            with patch("corpus.capture") as downloader:
                with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                    ensure_sample(cache, self.sample, "smoke", download=True)
                downloader.assert_not_called()
            self.assertEqual(target.read_bytes(), b"wrong")

    def test_frame_validation_rejects_truncation_and_extra_frames(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "sample.y4m"
            sample = {**self.sample, "width": 2, "height": 2}
            header = b"YUV4MPEG2 W2 H2 F60:1 Ip C420jpeg\n"
            frame = b"FRAME\n\x10\x10\x10\x10\x80\x80"
            path.write_bytes(header + frame)
            validate_frames(path, sample, 1)
            path.write_bytes(header + frame[:-1])
            with self.assertRaisesRegex(ValueError, "Truncated"):
                validate_frames(path, sample, 1)
            path.write_bytes(header + frame * 2)
            with self.assertRaisesRegex(ValueError, "unexpected bytes"):
                validate_frames(path, sample, 1)

    def test_reference_and_decode_require_the_pinned_chroma_siting(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "sample.y4m"
            sample = {**self.sample, "width": 2, "height": 2}
            frame = b"FRAME\n\x10\x10\x10\x10\x80\x80"
            for marker in ("C420mpeg2", "C420", ""):
                path.write_bytes(f"YUV4MPEG2 W2 H2 F60:1 Ip {marker}\n".encode("ascii") + frame)
                for check_rate in (True, False):
                    with self.assertRaisesRegex(ValueError, "incorrect Y4M shape"):
                        validate_frames(path, sample, 1, check_rate)

    def test_raw_obu_decode_clock_annotation_preserves_all_picture_bytes(self):
        with tempfile.TemporaryDirectory() as temporary:
            source, target = (Path(temporary) / f"{name}.y4m" for name in ("raw", "metric"))
            sample = {**self.sample, "width": 2, "height": 2}
            header = b"YUV4MPEG2 W2 H2 F0:0 Ip C420jpeg\n"
            frame = b"FRAME\n\x10\x10\x10\x10\x80\x80"
            source.write_bytes(header + frame)
            self.assertIsNone(prepare_decoded(source, target, sample, 1))
            self.assertEqual(source.read_bytes(), header + frame)
            self.assertEqual(target.read_bytes(), header.replace(b"F0:0", b"F60:1") + frame)
            source.write_bytes(header.replace(b"F0:0", b"F24:1") + frame)
            with self.assertRaisesRegex(ValueError, "clock conflicts"):
                prepare_decoded(source, target, sample, 1)


if __name__ == "__main__":
    unittest.main()
