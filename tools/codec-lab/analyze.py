"""Compare immutable Codec Lab result rows using log-rate PCHIP BD-rate."""

import argparse
import json
import math
import re
from collections import defaultdict
from pathlib import Path
from statistics import median

from av2 import METRIC_FILTER

LOCK = json.loads(Path(__file__).with_name("av2-lock.json").read_text(encoding="utf-8"))
CORPUS = json.loads(Path(__file__).with_name("corpus.json").read_text(encoding="utf-8"))
SAMPLES = {sample["id"]: sample for sample in CORPUS["samples"]}
PROFILE = "av2-lab-ra/v1"
PROFILE_SEGMENTS = {PROFILE: "baseline", "av2-lab-smoke/v1": "smoke"}
METRICS = ("psnr", "ssim")
METRIC_ARGUMENTS = [
    "-hide_banner", "-nostdin", "-i", "decoded.y4m", "-i", "reference.y4m",
    "-filter_complex_threads", "1", "-filter_complex", METRIC_FILTER,
    "-map", "[p]", "-map", "[s]", "-f", "null", "-",
]
MIN_POINTS = 4
MIN_QUALITY_OVERLAP = 0.5
MAX_BD_RATE = -2.0


def _endpoint(h0, h1, d0, d1):
    slope = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1)
    if slope * d0 <= 0:
        return 0.0
    if d0 * d1 < 0 and abs(slope) > 3 * abs(d0):
        return 3 * d0
    return slope


def _curve(points):
    if len(points) < MIN_POINTS:
        raise ValueError(f"at least {MIN_POINTS} operating points are required")
    if any(not math.isfinite(q) or not math.isfinite(rate) or rate <= 0 for q, rate in points):
        raise ValueError("quality and positive bitrate must be finite")
    by_rate = sorted(points, key=lambda point: point[1])
    x = [q for q, _ in by_rate]
    y = [math.log(rate) for _, rate in by_rate]
    if any(a >= b for a, b in zip(x, x[1:])) or any(a >= b for a, b in zip(y, y[1:])):
        raise ValueError("non-monotonic RD curve or duplicated point")
    return x, y


def _integral(x, y, low, high):
    widths = [b - a for a, b in zip(x, x[1:])]
    secants = [(b - a) / width for a, b, width in zip(y, y[1:], widths)]
    derivatives = [_endpoint(widths[0], widths[1], secants[0], secants[1])]
    for h0, h1, d0, d1 in zip(widths, widths[1:], secants, secants[1:]):
        w0, w1 = 2 * h1 + h0, h1 + 2 * h0
        derivatives.append((w0 + w1) / (w0 / d0 + w1 / d1))
    derivatives.append(_endpoint(widths[-1], widths[-2], secants[-1], secants[-2]))

    area = 0.0
    for i, width in enumerate(widths):
        start, end = max(low, x[i]), min(high, x[i + 1])
        if start >= end:
            continue
        t0, t1 = (start - x[i]) / width, (end - x[i]) / width
        diff = y[i + 1] - y[i]
        d0, d1 = width * derivatives[i], width * derivatives[i + 1]
        poly = (y[i], d0, 3 * diff - 2 * d0 - d1, -2 * diff + d0 + d1)
        area += width * sum(c * (t1 ** power - t0 ** power) / power
                            for power, c in enumerate(poly, start=1))
    return area


def bd_rate(anchor_points, candidate_points):
    """Average candidate bitrate difference at equal quality, over the common domain."""
    ax, ay = _curve(anchor_points)
    cx, cy = _curve(candidate_points)
    low, high = max(ax[0], cx[0]), min(ax[-1], cx[-1])
    shared = high - low
    if shared < MIN_QUALITY_OVERLAP * max(ax[-1] - ax[0], cx[-1] - cx[0]):
        raise ValueError("quality overlap is below 50% of one or both ranges")
    delta = (_integral(cx, cy, low, high) - _integral(ax, ay, low, high)) / shared
    return 100 * math.expm1(delta)


def _group(report):
    if report["schemaVersion"] != 1 or not isinstance(report["rows"], list):
        raise ValueError("expected a Codec Lab raw v1 report")
    groups = defaultdict(list)
    for row in report["rows"]:
        groups[row["sampleId"]].append(row)
    return groups


def _positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def _source(rows, segment):
    if len(rows) < MIN_POINTS or len({row["qp"] for row in rows}) != len(rows):
        raise ValueError("fewer than four distinct operating points or duplicate QP")
    for row in rows:
        if (row["sampleSha256"] != segment["sha256"]
                or row["referenceFrameCount"] != segment["frameCount"]):
            raise ValueError("source checksum or frame count differs from the corpus lock")
        if (row["streamIntegrityPassed"] is not True
                or type(row["sizeBytes"]) is not int or row["sizeBytes"] < 1
                or not all(_positive(row[key]) for key in ("bitrateBitsPerSecond", "encodeSeconds", "decodeSeconds"))):
            raise ValueError("stream verification, output size or timing evidence is invalid")
        if not math.isclose(row["bitrateBitsPerSecond"], _bitrate(row, segment), rel_tol=1e-9):
            raise ValueError("declared bitrate disagrees with output bytes and locked duration")
        if row.get("arguments", {}).get("metrics") != METRIC_ARGUMENTS:
            raise ValueError("metric command differs from the locked alignment and filter settings")
        psnr, ssim = (row["metrics"][metric] for metric in METRICS)
        if (not _positive(psnr) or isinstance(ssim, bool)
                or not isinstance(ssim, (int, float)) or not math.isfinite(ssim) or not -1 <= ssim <= 1):
            raise ValueError("PSNR or SSIM is outside its valid numeric domain")


def _bitrate(row, segment):
    return 8 * row["sizeBytes"] / segment["durationSeconds"]


def _metric_tool(report):
    tool = report["provenance"]["metrics"]
    if not all(isinstance(tool[field], str) and tool[field].strip()
               for field in ("implementation", "version", "sha256")) or not re.fullmatch(r"[0-9a-f]{64}", tool["sha256"]):
        raise ValueError("metric tool provenance is incomplete")
    return tool


def _valid_tools(provenance):
    return all(
        all(isinstance(provenance[role].get(field), str) and provenance[role][field].strip()
            for field in ("implementation", "version", "build", "sha256"))
        and re.fullmatch(r"[0-9a-f]{64}", provenance[role]["sha256"])
        for role in ("encoder", "decoder")
    )


def _encoder_arguments(sample, segment, qp):
    depth = sample["bitDepth"]
    count = segment["frameCount"]
    return [*LOCK["encoderArguments"], "--quiet", f"--limit={count}", f"--bit-depth={depth}",
            f"--input-bit-depth={depth}", f"--qp={qp}", "--output=encoded.obu", "reference.y4m"]


def _valid_anchor_toolchain(toolchain):
    target = toolchain.get("targetCpu", "generic")
    profiles = LOCK["avm"]["cmakeProfiles"]
    if target not in profiles:
        return False
    expected = {flag.split("=", 1)[0]: flag for flag in [*profiles[target], *LOCK["avm"]["cmakeOptions"]]}
    configured = toolchain.get("configureArguments", [])
    locked_flags = [flag for flag in configured if flag.split("=", 1)[0] in expected]
    if (not toolchain.get("compiler") or not toolchain.get("cmake")
            or not toolchain.get("buildArguments") or sorted(locked_flags) != sorted(expected.values())):
        return False
    assembler = toolchain.get("assembler")
    if target == "generic":
        return assembler is None
    return (
        isinstance(assembler, dict) and assembler.get("implementation") == "nasm"
        and isinstance(assembler.get("version"), str) and bool(assembler["version"].strip())
        and isinstance(assembler.get("sha256"), str) and re.fullmatch(r"[0-9a-f]{64}", assembler["sha256"])
        is not None
    )


def _is_pinned_av2(report, groups):
    provenance = report["provenance"]
    toolchain = provenance.get("toolchain", {})
    if not (
        report["codec"] == "av2"
        and provenance.get("specification") == LOCK["specification"]
        and provenance.get("ctcMethodology") == LOCK["ctcMethodology"]
        and _valid_tools(provenance)
        and all(
            provenance[role]["implementation"] == executable
            and provenance[role]["version"] == LOCK["avm"]["tag"]
            and provenance[role]["build"] == LOCK["avm"]["commit"]
            for role, executable in (("encoder", "avmenc"), ("decoder", "avmdec"))
        )
        and _valid_anchor_toolchain(toolchain)
    ):
        return False
    for sample_id, rows in groups.items():
        if sample_id not in SAMPLES or sorted(row["qp"] for row in rows) != sorted(LOCK["qp"]):
            return False
        sample = SAMPLES[sample_id]
        segment = sample["segments"]["baseline"]
        if any(row.get("arguments", {}).get("encoder") != _encoder_arguments(sample, segment, row["qp"])
               for row in rows):
            return False
    return bool(groups)


def _compare(sample, anchor, candidate, comparable_metrics, segment):
    row = {"sampleId": sample, "anchorPoints": len(anchor), "candidatePoints": len(candidate),
           "bdRatePercent": None, "timingSecondsMedian": None, "subjectiveReviewRequired": False, "reason": None}
    try:
        if not comparable_metrics:
            raise ValueError("metric implementations, builds, versions or models differ")
        if segment is None:
            raise ValueError("sample or comparison profile is outside the corpus lock")
        _source(anchor, segment)
        _source(candidate, segment)
        rates = {}
        for metric in METRICS:
            left = [(point["metrics"][metric], _bitrate(point, segment)) for point in anchor]
            right = [(point["metrics"][metric], _bitrate(point, segment)) for point in candidate]
            rates[metric] = bd_rate(left, right)
        row["bdRatePercent"] = rates
        row["subjectiveReviewRequired"] = min(rates.values()) < 0 < max(rates.values())
        row["timingSecondsMedian"] = {
            role: {stage: median(point[stage + "Seconds"] for point in results) for stage in ("encode", "decode")}
            for role, results in (("anchor", anchor), ("candidate", candidate))
        }
    except (ValueError, TypeError, KeyError, OverflowError) as error:
        row["reason"] = str(error)
    return row


def analyze(anchor, candidate):
    a, c = _group(anchor), _group(candidate)
    comparable_metrics = _metric_tool(anchor) == _metric_tool(candidate)
    profile = PROFILE_SEGMENTS.get(anchor["profile"]) if anchor["profile"] == candidate["profile"] else None
    comparisons = [
        _compare(sample_id, a.get(sample_id, []), c.get(sample_id, []), comparable_metrics,
                 SAMPLES[sample_id]["segments"][profile] if profile and sample_id in SAMPLES else None)
        for sample_id in sorted(a.keys() | c.keys())
    ]
    gate = {
        "requiresPinnedAv2": _is_pinned_av2(anchor, a),
        "candidateToolProvenance": _valid_tools(candidate["provenance"]),
        "fullProfile": anchor["profile"] == candidate["profile"] == PROFILE,
        "completeReports": anchor.get("complete") is True and candidate.get("complete") is True,
        "sameCorpusVersion": anchor["corpusVersion"] == candidate["corpusVersion"] == CORPUS["corpusVersion"],
        "sameHostClass": anchor["provenance"]["environment"] == candidate["provenance"]["environment"],
        "allSequencesCompared": a.keys() == c.keys() == SAMPLES.keys(),
        "allMetricSavings": bool(comparisons) and all(
            row["bdRatePercent"] is not None
            and not row["subjectiveReviewRequired"]
            and all(rate <= MAX_BD_RATE for rate in row["bdRatePercent"].values())
            for row in comparisons
        ),
    }
    return {"schemaVersion": 1, "method": "BD-rate, PCHIP of natural-log bitrate",
            "claimScope": "objective bitrate at equal PSNR and SSIM on the declared corpus",
            "criteria": {"minimumPointsPerCurve": MIN_POINTS, "requiredSequences": sorted(SAMPLES),
                         "minimumQualityOverlap": MIN_QUALITY_OVERLAP, "maxBdRatePercentPerMetricPerSequence": MAX_BD_RATE},
            "gate": gate, "betterThanAv2": all(gate.values()), "comparisons": comparisons}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("anchor", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    try:
        reports = [json.loads(path.read_text(encoding="utf-8")) for path in (args.anchor, args.candidate)]
        print(json.dumps(analyze(*reports), indent=2, allow_nan=False))
    except (OSError, ValueError, TypeError, KeyError, OverflowError) as error:
        parser.exit(2, f"Invalid benchmark evidence: {error}\n")


if __name__ == "__main__":
    main()
