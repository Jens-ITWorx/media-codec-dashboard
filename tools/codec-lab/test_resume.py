import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import av2


class ResumeTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.source = self.base / "reference.y4m"
        self.source.write_bytes(b"test reference")
        self.sample = {"id": "sample", "segments": {"baseline": {
            "frameCount": 65, "sha256": av2.sha256(self.source),
        }}}
        self.results = self.base / "results"
        self.args = argparse.Namespace(
            profile="baseline", sample=None, results=self.results, cache=self.base,
            resume=False, verify=False,
        )
        self.lock = {"qp": [110, 160]}
        self.rows = {qp: {"sampleId": "sample", "qp": qp} for qp in self.lock["qp"]}
        for name, kwargs in {
            "load_lock": {"return_value": self.lock},
            "load_manifest": {"return_value": {"samples": [self.sample], "corpusVersion": 1}},
            "select_samples": {"return_value": [self.sample]},
            "run_provenance": {"return_value": ({}, self.base / "ffmpeg", {"source": "test"})},
            "ensure_sample": {"return_value": self.source},
            "validate_frames": {},
            "verify_saved_point": {},
            "experiment_payload": {"return_value": {"fixture": True}},
        }.items():
            setting = patch.object(av2, name, **kwargs)
            self.addCleanup(setting.stop)
            setattr(self, name, setting.start())

    def measure(self, _sample, _segment, qp, reference, directory, *_inputs):
        directory.mkdir()
        av2.stage_reference(reference, directory / reference.name)
        for name in ("encoded.obu", "avm-output.y4m", "decoded.y4m", "psnr.log", "ssim.log", "metrics.log"):
            (directory / name).write_bytes(b"fixture")
        return self.rows[qp]

    def interrupt(self, *args):
        if args[2] == 160:
            args[4].mkdir()
            (args[4] / "encoder.log").write_text("interrupted", encoding="utf-8")
            raise ValueError("interrupted")
        return self.measure(*args)

    def test_resume_verifies_saved_row_and_retries_only_interrupted_point(self):
        with patch.object(av2, "measure_point", side_effect=self.interrupt):
            with self.assertRaisesRegex(ValueError, "interrupted"):
                av2.run_baseline(self.args)
        self.args.resume = True
        with patch.object(av2, "measure_point", side_effect=self.measure) as measure:
            av2.run_baseline(self.args)
        self.assertEqual([call.args[2] for call in measure.call_args_list], [160])
        self.verify_saved_point.assert_called_once()
        report = av2.json.loads((self.results / "raw-report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["rows"], list(self.rows.values()))
        self.assertTrue(report["complete"])
        saved = list((self.results / "sample").glob("qp-160.interrupted-*"))
        self.assertEqual(len(saved), 1)
        self.assertEqual((saved[0] / "encoder.log").read_text(encoding="utf-8"), "interrupted")

    def test_verify_rejects_incomplete_and_rechecks_every_completed_point(self):
        with patch.object(av2, "measure_point", side_effect=self.interrupt):
            with self.assertRaises(ValueError):
                av2.run_baseline(self.args)
        self.args.verify = True
        with self.assertRaisesRegex(ValueError, "incomplete"):
            av2.run_baseline(self.args)
        self.args.verify = False
        self.args.resume = True
        with patch.object(av2, "measure_point", side_effect=self.measure):
            av2.run_baseline(self.args)
        self.verify_saved_point.reset_mock()
        self.args.resume = False
        self.args.verify = True
        with patch.object(av2, "measure_point") as measure:
            av2.run_baseline(self.args)
        measure.assert_not_called()
        self.assertEqual(self.verify_saved_point.call_count, 2)

    def test_resume_refuses_provenance_change_before_encoding(self):
        with patch.object(av2, "measure_point", side_effect=self.interrupt):
            with self.assertRaises(ValueError):
                av2.run_baseline(self.args)
        self.args.resume = True
        self.run_provenance.return_value = ({}, self.base / "ffmpeg", {"source": "different"})
        with patch.object(av2, "measure_point") as measure:
            with self.assertRaisesRegex(ValueError, "provenance"):
                av2.run_baseline(self.args)
        measure.assert_not_called()


if __name__ == "__main__":
    unittest.main()
