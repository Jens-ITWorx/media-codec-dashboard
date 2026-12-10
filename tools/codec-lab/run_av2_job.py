"""Resume and verify the full AV2 matrix from a local scheduler."""

import argparse
from contextlib import redirect_stdout
import json
from datetime import datetime, timezone
from pathlib import Path

from av2 import checkpoint, run_baseline
from corpus import sha256


def run_job(root):
    results = root / "results"
    report_path = results / "raw-report.json"
    receipt_path = root / "verified.json"
    options = argparse.Namespace(
        profile="baseline", sample=None, results=results, cache=root / "cache",
        avm_workspace=root / "avm", ffmpeg=str(root / "ffmpeg.exe"),
        ffmpeg_receipt=root / "ffmpeg-receipt.json", resume=True, verify=False,
    )
    with (root / "run.log").open("a", encoding="utf-8") as log, redirect_stdout(log):
        print(f"{datetime.now(timezone.utc).isoformat()} - AV2 benchmark job started", flush=True)
        run_baseline(options)
        options.resume = False
        options.verify = True
        run_baseline(options)
        report = json.loads(report_path.read_text(encoding="utf-8"))
        if report["complete"] is not True or len(report["rows"]) != 28:
            raise ValueError("AV2 benchmark requires 28 verified points")
        checkpoint({
            "verifiedAt": datetime.now(timezone.utc).isoformat(),
            "points": len(report["rows"]),
            "reportSha256": sha256(report_path),
        }, receipt_path)
        print("AV2 benchmark complete: verified 28/28 points", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job_root", type=Path)
    run_job(parser.parse_args().job_root.resolve())
