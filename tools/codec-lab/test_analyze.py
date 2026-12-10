import json
from pathlib import Path
import unittest

from analyze import METRIC_ARGUMENTS, analyze, bd_rate


LOCK = json.loads(Path(__file__).with_name("av2-lock.json").read_text(encoding="utf-8"))
CORPUS = json.loads(Path(__file__).with_name("corpus.json").read_text(encoding="utf-8"))


class AnalysisTest(unittest.TestCase):
    @staticmethod
    def report(label, multiplier=1, profile="av2-lab-ra/v1"):
        rows = []
        for sample in sorted(CORPUS["samples"], key=lambda entry: entry["id"]):
            segment = sample["segments"]["baseline" if profile == "av2-lab-ra/v1" else "smoke"]
            for step, qp in enumerate(LOCK["qp"]):
                size = int(multiplier * 500 * 2 ** step)
                depth = sample["bitDepth"]
                count = segment["frameCount"]
                rows.append({
                    "sampleId": sample["id"], "sampleSha256": segment["sha256"], "referenceFrameCount": count,
                    "qp": qp, "bitrateBitsPerSecond": size * 8 / segment["durationSeconds"], "sizeBytes": size,
                    "metrics": {"psnr": 30 + step, "ssim": 0.8 + step * 0.03},
                    "encodeSeconds": 10, "decodeSeconds": 2, "streamIntegrityPassed": True,
                    "arguments": {
                        "encoder": [*LOCK["encoderArguments"], "--quiet", f"--limit={count}", f"--bit-depth={depth}",
                                    f"--input-bit-depth={depth}", f"--qp={qp}", "--output=encoded.obu", "reference.y4m"],
                        "metrics": list(METRIC_ARGUMENTS),
                    },
                })
        return {
            "schemaVersion": 1,
            "profile": profile,
            "complete": True,
            "corpusVersion": CORPUS["corpusVersion"],
            "codec": label,
            "provenance": {
                "encoder": {"implementation": "avmenc", "version": LOCK["avm"]["tag"],
                            "build": LOCK["avm"]["commit"], "sha256": "a" * 64},
                "decoder": {"implementation": "avmdec", "version": LOCK["avm"]["tag"],
                            "build": LOCK["avm"]["commit"], "sha256": "b" * 64},
                "metrics": {"implementation": "FFmpeg", "version": "1", "sha256": "f" * 64},
                "environment": {"os": "Linux", "architecture": "x86_64", "cpu": "fixture"},
                "toolchain": {"compiler": {"id": "fixture"}, "cmake": "3.30",
                              "configureArguments": [*LOCK["avm"]["cmakeProfiles"]["generic"],
                                                     *LOCK["avm"]["cmakeOptions"]],
                              "buildArguments": ["--target", "avmenc", "avmdec"], "targetCpu": "generic"},
                "specification": LOCK["specification"],
                "ctcMethodology": LOCK["ctcMethodology"],
            },
            "rows": rows,
        }

    def test_constant_ratio_and_clipped_quality_overlap(self):
        anchor = [(float(q), 100.0 * 2 ** q) for q in range(5)]
        candidate = [(float(q), 80.0 * 2 ** q) for q in range(1, 6)]
        self.assertAlmostEqual(bd_rate(anchor, candidate), -20.0, places=9)

    def test_only_predeclared_multi_metric_and_sequence_gate_can_pass(self):
        outcome = analyze(self.report("av2"), self.report("candidate", 0.8))
        self.assertTrue(outcome["betterThanAv2"])
        self.assertEqual(len(outcome["comparisons"]), len(CORPUS["samples"]))
        for row in outcome["comparisons"]:
            self.assertAlmostEqual(row["bdRatePercent"]["psnr"], -20.0)
            self.assertAlmostEqual(row["bdRatePercent"]["ssim"], -20.0)
        self.assertFalse(analyze(self.report("av2"), self.report("candidate", 0.995))["betterThanAv2"])

    def test_nonmonotonic_missing_point_and_different_source_fail_closed(self):
        for index, change in [
            (0, {"metrics": {"psnr": 37, "ssim": 0.8}}),
            (0, {"sampleSha256": "f" * 64}),
            (0, {"referenceFrameCount": 5}),
            (0, {"streamIntegrityPassed": False}),
        ]:
            with self.subTest(change=change):
                candidate = self.report("candidate", 0.8)
                candidate["rows"][index].update(change)
                result = analyze(self.report("av2"), candidate)
                self.assertFalse(result["betterThanAv2"])
                self.assertIsNone(result["comparisons"][0]["bdRatePercent"])
        candidate = self.report("candidate", 0.8)
        del candidate["rows"][0]
        self.assertIsNone(analyze(self.report("av2"), candidate)["comparisons"][0]["bdRatePercent"])

    def test_metrics_disagree_and_smoke_cannot_support_claim(self):
        candidate = self.report("candidate", 0.8)
        for row in candidate["rows"]:
            row["metrics"]["ssim"] -= 0.025
        result = analyze(self.report("av2"), candidate)
        self.assertFalse(result["betterThanAv2"])
        self.assertTrue(result["comparisons"][0]["subjectiveReviewRequired"])
        smoke = self.report("candidate", 0.8, "av2-lab-smoke/v1")
        self.assertFalse(analyze(self.report("av2"), smoke)["betterThanAv2"])

    def test_smoke_labels_missing_sequences_and_unpinned_tools_are_not_an_anchor(self):
        anchor, candidate = self.report("av2"), self.report("candidate", 0.8)
        anchor["rows"] = anchor["rows"][:12]
        candidate["rows"] = candidate["rows"][:12]
        self.assertFalse(analyze(anchor, candidate)["betterThanAv2"])

        for changed_value in ["PRE-" + LOCK["avm"]["commit"], ""]:
            anchor = self.report("av2")
            anchor["provenance"]["encoder"]["build"] = changed_value
            self.assertFalse(analyze(anchor, self.report("candidate", 0.8))["betterThanAv2"])
        anchor = self.report("av2")
        anchor["rows"][0]["arguments"]["encoder"].append("--cpu-used=9")
        self.assertFalse(analyze(anchor, self.report("candidate", 0.8))["betterThanAv2"])

    def test_x86_anchor_requires_assembler_and_rejects_overridden_settings(self):
        anchor = self.report("av2")
        toolchain = anchor["provenance"]["toolchain"]
        toolchain["targetCpu"] = "x86_64"
        toolchain["configureArguments"] = [*LOCK["avm"]["cmakeProfiles"]["x86_64"], *LOCK["avm"]["cmakeOptions"]]
        candidate = self.report("candidate", 0.8)
        self.assertFalse(analyze(anchor, candidate)["betterThanAv2"])
        toolchain["assembler"] = {"implementation": "nasm", "version": "3.02", "sha256": "c" * 64}
        self.assertTrue(analyze(anchor, candidate)["betterThanAv2"])
        toolchain["configureArguments"].append("-DENABLE_TOOLS=1")
        self.assertFalse(analyze(anchor, candidate)["betterThanAv2"])

    def test_checkpoint_rows_are_visible_and_cannot_support_a_claim(self):
        anchor = self.report("av2")
        anchor["complete"] = False
        result = analyze(anchor, self.report("candidate", 0.8))
        self.assertIsNotNone(result["comparisons"][0]["bdRatePercent"])
        self.assertFalse(result["gate"]["completeReports"])
        self.assertFalse(result["betterThanAv2"])

    def test_bitrate_field_cannot_claim_smaller_outputs_without_fewer_bytes(self):
        anchor, candidate = self.report("av2"), self.report("candidate")
        for row in candidate["rows"]:
            row["bitrateBitsPerSecond"] *= 0.8
        result = analyze(anchor, candidate)
        self.assertFalse(result["betterThanAv2"])
        self.assertIsNone(result["comparisons"][0]["bdRatePercent"])

    def test_incomparable_filter_and_impossible_ssim_are_rejected(self):
        for mutation in ("filter", "ssim"):
            candidate = self.report("candidate", 0.8)
            if mutation == "filter":
                candidate["rows"][0]["arguments"]["metrics"].extend(["--model", "unknown"])
            else:
                candidate["rows"][0]["metrics"]["ssim"] = 1.01
            result = analyze(self.report("av2"), candidate)
            self.assertFalse(result["betterThanAv2"])
            self.assertIsNone(result["comparisons"][0]["bdRatePercent"])

    def test_metric_provenance_must_match(self):
        candidate = self.report("candidate", 0.8)
        candidate["provenance"]["metrics"]["version"] = "2"
        outcome = analyze(self.report("av2"), candidate)
        self.assertFalse(outcome["betterThanAv2"])
        self.assertIsNone(outcome["comparisons"][0]["bdRatePercent"])


if __name__ == "__main__":
    unittest.main()
