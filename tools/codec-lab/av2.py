"""Encode, decode and measure the pinned AV2 reference baseline."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
from tempfile import TemporaryFile
import time
from uuid import uuid4

from build_avm import cmake_options, load_lock
from corpus import (
    DEFAULT_CACHE, check_shape, ensure_sample, load_manifest, select_samples, sha256,
    validate_frames, y4m_header,
)


PROFILE_IDS = {"baseline": "av2-lab-ra/v1", "smoke": "av2-lab-smoke/v1"}
DETACHED_PROCESS = getattr(subprocess, "DETACHED_PROCESS", 0)
METRIC_FILTER = (
    "[0:v]settb=1/1000,setpts=N,split=2[a1][a2];"
    "[1:v]settb=1/1000,setpts=N,split=2[b1][b2];"
    "[a1][b1]psnr=stats_file=psnr.log[p];[a2][b2]ssim=stats_file=ssim.log[s]"
)


def run_logged(executable, arguments, directory, filename):
    started = time.perf_counter()
    with (directory / filename).open("wb") as log:
        completed = subprocess.run(
            [str(executable), *arguments], cwd=directory, stdin=subprocess.DEVNULL,
            stdout=log, stderr=subprocess.STDOUT, creationflags=DETACHED_PROCESS,
        )
    if completed.returncode:
        raise ValueError(f"{executable.name} exited {completed.returncode}; see {directory / filename}")
    return time.perf_counter() - started


def verify_tools(workspace, lock):
    receipt = json.loads((workspace / "receipt.json").read_text(encoding="utf-8"))
    avm = lock["avm"]
    target_cpu = receipt.setdefault("targetCpu", "generic")
    assembler = receipt.setdefault("assembler", None)
    if not isinstance(target_cpu, str) or target_cpu not in avm["cmakeProfiles"]:
        raise ValueError("Unknown AVM CPU target in the build receipt")
    expected = ["-S", "src", "-B", "build", *cmake_options(avm, target_cpu)]
    configured = receipt["configureArguments"]
    trailing = configured[len(expected):]
    if (
        receipt["schemaVersion"] != 1 or receipt["commit"] != avm["commit"] or receipt["tag"] != avm["tag"]
        or configured[:len(expected)] != expected
        or (trailing and (len(trailing) != 2 or trailing[0] != "-G" or not trailing[1]))
    ):
        raise ValueError("AVM build receipt differs from av2-lock.json")
    if target_cpu == "x86_64" and (
        not isinstance(assembler, dict)
        or assembler.get("implementation") != "nasm"
        or not isinstance(assembler.get("version"), str)
        or not assembler.get("version", "").startswith("NASM version ")
        or not isinstance(assembler.get("sha256"), str)
        or not re.fullmatch(r"[0-9a-f]{64}", assembler.get("sha256", ""))
    ):
        raise ValueError("The x86_64 receipt is missing valid NASM provenance")
    if target_cpu == "generic" and assembler is not None:
        raise ValueError("The generic receipt cannot contain a NASM build")
    paths = {}
    for name in ("avmenc", "avmdec"):
        tool = receipt["tools"][name]
        executable = (workspace / tool["file"]).resolve()
        if (
            not executable.is_relative_to(workspace / "build")
            or executable.stem != name
            or sha256(executable) != tool["sha256"]
        ):
            raise ValueError(f"{name} executable differs from the AVM build receipt")
        paths[name] = executable
    return paths, receipt


def metric_value(text, expression, name):
    match = re.search(expression, text)
    if not match:
        raise ValueError(f"FFmpeg did not report {name}")
    value = float(match.group(1))
    if not math.isfinite(value):
        raise ValueError(f"{name} is infinite or invalid")
    return value


def stage_reference(source, target):
    try:
        os.link(source, target)
    except OSError:
        pending = target.with_suffix(".copying")
        with source.open("rb") as original, pending.open("wb") as output:
            shutil.copyfileobj(original, output, length=1024 * 1024)
            output.flush()
            os.fsync(output.fileno())
        pending.replace(target)


def prepare_decoded(source, target, sample, count):
    # Raw AV2 OBU carries no container clock. Keep the AVM output and annotate a
    # separate Y4M with the reference cadence for FFmpeg's demuxer.
    with source.open("rb") as raw:
        header, shape, _ = y4m_header(raw)
        check_shape(shape, sample, check_rate=False)
        rate = Fraction(sample["frameRate"])
        if shape["frameRate"] not in (None, rate):
            raise ValueError(f"{sample['id']}: decoded Y4M clock conflicts with the reference cadence")
        marker = f"F{rate.numerator}:{rate.denominator}".encode("ascii")
        annotated = re.sub(rb"(?<= )F[0-9]+:[0-9]+(?=\s)", marker, header, count=1)
        if annotated != header:
            with target.open("wb") as output:
                output.write(annotated)
                shutil.copyfileobj(raw, output, length=1024 * 1024)
    if annotated == header:
        stage_reference(source, target)
    validate_frames(target, sample, count)
    return str(shape["frameRate"]) if shape["frameRate"] is not None else None


def point_arguments(sample, segment, qp, reference_name, lock):
    count, depth = segment["frameCount"], sample["bitDepth"]
    encode = [
        *lock["encoderArguments"], "--quiet", f"--limit={count}", f"--bit-depth={depth}",
        f"--input-bit-depth={depth}", f"--qp={qp}", "--output=encoded.obu", reference_name,
    ]
    decode = [
        "--threads=1", "--summary", "--verbose", "--output=avm-output.y4m", "encoded.obu",
    ]
    metric_args = [
        "-hide_banner", "-nostdin", "-i", "decoded.y4m", "-i", reference_name,
        "-filter_complex_threads", "1", "-filter_complex", METRIC_FILTER,
        "-map", "[p]", "-map", "[s]", "-f", "null", "-",
    ]
    return {"encoder": encode, "decoder": decode, "metrics": metric_args}


def read_point(sample, segment, qp, directory, arguments, encode_seconds, decode_seconds, original_rate):
    output, decoded = directory / "encoded.obu", directory / "decoded.y4m"
    original_decode = directory / "avm-output.y4m"
    count = segment["frameCount"]
    for filename in ("psnr.log", "ssim.log"):
        frames = (directory / filename).read_text(encoding="utf-8").splitlines()
        if len(frames) != count or any(not line.startswith(f"n:{i} ") for i, line in enumerate(frames, 1)):
            raise ValueError(f"{sample['id']} QP {qp}: {filename} does not cover all aligned frames")
    metrics = (directory / "metrics.log").read_text(encoding="utf-8")
    size = output.stat().st_size
    if not size:
        raise ValueError(f"{sample['id']} QP {qp}: empty OBU")
    return {
        "sampleId": sample["id"],
        "sampleSha256": segment["sha256"],
        "referenceFrameCount": count,
        "qp": qp,
        "outputSha256": sha256(output),
        "decodedSha256": sha256(decoded),
        "decoderOutputSha256": sha256(original_decode),
        "decoderOutputFrameRate": original_rate,
        "sizeBytes": size,
        "bitrateBitsPerSecond": size * 8 / segment["durationSeconds"],
        "encodeSeconds": encode_seconds,
        "decodeSeconds": decode_seconds,
        "metrics": {
            "psnr": metric_value(metrics, r"PSNR .*?\baverage:(\S+)", "PSNR"),
            "ssim": metric_value(metrics, r"SSIM .*?\bAll:(\S+)", "SSIM"),
        },
        "streamIntegrityPassed": True,
        "arguments": arguments,
    }


def measure_point(sample, segment, qp, reference, directory, tools, ffmpeg, lock):
    directory.mkdir()
    stage_reference(reference, directory / reference.name)
    arguments = point_arguments(sample, segment, qp, reference.name, lock)
    encode_seconds = run_logged(tools["avmenc"], arguments["encoder"], directory, "encoder.log")
    decode_seconds = run_logged(tools["avmdec"], arguments["decoder"], directory, "decoder.log")
    original_rate = prepare_decoded(
        directory / "avm-output.y4m", directory / "decoded.y4m", sample, segment["frameCount"],
    )
    run_logged(ffmpeg, arguments["metrics"], directory, "metrics.log")
    return read_point(sample, segment, qp, directory, arguments, encode_seconds, decode_seconds, original_rate)


def experiment_payload(report, row, sample, segment):
    provenance = report["provenance"]
    toolchain = provenance["toolchain"]
    compiler = toolchain["compiler"]
    metrics = {
        key: {
            "value": value,
            "implementation": provenance["metrics"]["implementation"],
            "version": provenance["metrics"]["version"],
            "model": None,
        }
        for key, value in row["metrics"].items()
    }
    metrics.update(
        encodeSeconds=row["encodeSeconds"],
        decodeSeconds=row["decodeSeconds"],
        encodeFps=row["referenceFrameCount"] / row["encodeSeconds"],
        decodeFps=row["referenceFrameCount"] / row["decodeSeconds"],
    )
    payload = {
        "schemaVersion": 1,
        "createdAt": report["createdAt"],
        "sample": {
            **{key: sample[key] for key in (
                "id", "width", "height", "bitDepth", "dynamicRange", "license", "sourceUri", "tags",
            )},
            "sha256": row["sampleSha256"],
            "durationSeconds": segment["durationSeconds"],
            "frameRate": float(Fraction(sample["frameRate"])),
        },
        "encoder": {
            **{key: provenance["encoder"][key] for key in ("implementation", "version", "build")},
            "codec": report["codec"],
            "hardwareAccelerated": False,
            "arguments": row["arguments"]["encoder"],
        },
        "decoder": {
            **{key: provenance["decoder"][key] for key in ("implementation", "version", "build")},
            "hardwareAccelerated": False,
        },
        "output": {
            "sha256": row["outputSha256"],
            "sizeBytes": row["sizeBytes"],
            "bitrateBitsPerSecond": row["bitrateBitsPerSecond"],
            "container": "obu",
            "pixelFormat": sample["pixelFormat"],
            "bitDepth": sample["bitDepth"],
            "streamIntegrityPassed": row["streamIntegrityPassed"],
            "hdrMetadataPassed": None,
        },
        "metrics": metrics,
        "environment": {
            **provenance["environment"],
            "toolchain": f'{compiler["ID"]} {compiler["VERSION"]}, {toolchain["cmake"]}, '
                         f'{toolchain["targetCpu"]} CPU target',
        },
        "notes": f'Codec Lab {report["profile"]}, {row["referenceFrameCount"]} display frames, '
                 f'AV2 qindex {row["qp"]}. Measured with aligned SDR YUV samples.',
    }
    if sample["attribution"]:
        payload["notes"] += f' Source excerpt: {sample["attribution"]} ({sample["license"]}).'
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False)
    payload["experimentId"] = "av2-" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return payload


def checkpoint(report, raw_report):
    pending = raw_report.with_suffix(".tmp")
    with pending.open("w", encoding="utf-8", newline="\n") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    pending.replace(raw_report)


@contextmanager
def result_lock(results):
    with (results / ".run.lock").open("a+b") as stream:
        if os.name == "nt":
            import msvcrt

            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def host_environment():
    if os.name == "nt":
        # The startup task runs before any interactive Windows session exists.
        # These machine variables avoid the WMI and console probes in platform.uname().
        architecture = os.environ.get("PROCESSOR_ARCHITEW6432") or os.environ.get("PROCESSOR_ARCHITECTURE", "")
        return {"os": "Windows", "architecture": architecture,
                "cpu": os.environ.get("PROCESSOR_IDENTIFIER", architecture)}
    host = platform.uname()
    cpu = host.processor
    if host.system == "Linux":
        match = re.search(r"^model name\s*:\s*(.+)$", Path("/proc/cpuinfo").read_text(), re.MULTILINE)
        if match:
            cpu = match.group(1)
    return {"os": host.system, "architecture": host.machine, "cpu": cpu}


def run_provenance(args, lock):
    ffmpeg_exe = shutil.which(args.ffmpeg)
    if not ffmpeg_exe:
        raise FileNotFoundError("FFmpeg is required for PSNR and SSIM")
    ffmpeg = Path(ffmpeg_exe).resolve()
    ffmpeg_sha256 = sha256(ffmpeg)
    version_receipt = getattr(args, "ffmpeg_receipt", None)
    if version_receipt:
        version = json.loads(version_receipt.read_text(encoding="utf-8-sig"))
        if version["sha256"] != ffmpeg_sha256:
            raise ValueError("FFmpeg binary differs from the version receipt")
        ffmpeg_version = version["version"]
    else:
        with TemporaryFile() as version_log:
            subprocess.run([str(ffmpeg), "-version"], stdin=subprocess.DEVNULL, stdout=version_log,
                           stderr=subprocess.STDOUT, check=True, creationflags=DETACHED_PROCESS, timeout=60)
            version_log.seek(0)
            ffmpeg_version = version_log.readline().decode("utf-8").strip()
    if not ffmpeg_version.startswith("ffmpeg version "):
        raise ValueError("Unable to identify the FFmpeg build")
    tools, receipt = verify_tools(args.avm_workspace.resolve(), lock)
    provenance = {
        "encoder": {
            "implementation": "avmenc",
            "version": receipt["tag"],
            "build": receipt["commit"],
            "sha256": receipt["tools"]["avmenc"]["sha256"],
        },
        "decoder": {
            "implementation": "avmdec",
            "version": receipt["tag"],
            "build": receipt["commit"],
            "sha256": receipt["tools"]["avmdec"]["sha256"],
        },
        "metrics": {
            "implementation": "FFmpeg YUV PSNR/SSIM",
            "version": ffmpeg_version,
            "sha256": ffmpeg_sha256,
        },
        "environment": host_environment(),
        "toolchain": {
            key: receipt[key] for key in (
                "compiler", "cmake", "configureArguments", "buildArguments", "targetCpu", "assembler",
            )
        },
        "specification": lock["specification"],
        "ctcMethodology": lock["ctcMethodology"],
    }
    return tools, ffmpeg, provenance


def verify_saved_point(report, row, sample, segment, qp, directory, lock):
    reference = directory / "reference.y4m"
    if sha256(reference) != segment["sha256"]:
        raise ValueError(f"{sample['id']} QP {qp}: retained reference differs from the corpus")
    count = segment["frameCount"]
    validate_frames(reference, sample, count)
    validate_frames(directory / "decoded.y4m", sample, count)
    raw = directory / "avm-output.y4m"
    validate_frames(raw, sample, count, check_rate=False)
    with raw.open("rb") as original:
        _, shape, _ = y4m_header(original)
    rate = shape["frameRate"]
    if rate not in (None, Fraction(sample["frameRate"])):
        raise ValueError(f"{sample['id']} QP {qp}: raw decoder clock conflicts with the corpus")
    timings = [row["encodeSeconds"], row["decodeSeconds"]]
    if any(not isinstance(value, (int, float)) or isinstance(value, bool)
           or not math.isfinite(value) or value <= 0 for value in timings):
        raise ValueError(f"{sample['id']} QP {qp}: invalid timings")
    arguments = point_arguments(sample, segment, qp, reference.name, lock)
    current = read_point(sample, segment, qp, directory, arguments, *timings, str(rate) if rate else None)
    payload = json.loads((directory / "experiment.json").read_text(encoding="utf-8"))
    if current != row or payload != experiment_payload(report, row, sample, segment):
        raise ValueError(f"{sample['id']} QP {qp}: retained evidence does not match the checkpoint")


def read_checkpoint(raw_report, definition, points, results, lock, verify):
    report = json.loads(raw_report.read_text(encoding="utf-8"))
    if not isinstance(report, dict):
        raise ValueError("Invalid AV2 checkpoint")
    if any(report.get(key) != value for key, value in definition.items()
           if key != "expectedPoints" or key in report):
        raise ValueError("Checkpoint provenance or measurement plan differs from this run")
    if (type(report.get("complete")) is not bool or not isinstance(report.get("rows"), list)
            or not isinstance(report.get("createdAt"), str)):
        raise ValueError("Invalid AV2 checkpoint")
    completed = [[row["sampleId"], row["qp"]] for row in report["rows"]]
    expected = definition["expectedPoints"]
    if completed != expected[:len(completed)] or (report["complete"] and completed != expected):
        raise ValueError("Checkpoint contains duplicate, out-of-order or missing verified points")
    if verify and not report["complete"]:
        raise ValueError("Benchmark checkpoint is incomplete")
    for row, (sample, segment, qp) in zip(report["rows"], points):
        directory = results / sample["id"] / f"qp-{qp}"
        verify_saved_point(report, row, sample, segment, qp, directory, lock)
    report["expectedPoints"] = expected
    return report


def record_remaining(report, points, results, raw_report, args, tools, ffmpeg, lock):
    for sample, segment, qp in points[len(report["rows"]):]:
        cached_reference = ensure_sample(args.cache, sample, args.profile).resolve()
        sample_directory = results / sample["id"]
        sample_directory.mkdir(exist_ok=True)
        reference = sample_directory / "reference.y4m"
        if not reference.exists():
            stage_reference(cached_reference, reference)
        if sha256(reference) != segment["sha256"]:
            raise ValueError(f"{sample['id']}: staged reference differs from the corpus")
        validate_frames(reference, sample, segment["frameCount"])
        directory = sample_directory / f"qp-{qp}"
        if directory.exists():
            directory.rename(directory.with_name(f"{directory.name}.interrupted-{uuid4().hex}"))
        print(f"Encoding {sample['id']} QP {qp} ({len(report['rows'])}/{len(points)} verified)", flush=True)
        row = measure_point(sample, segment, qp, reference, directory, tools, ffmpeg, lock)
        payload = experiment_payload(report, row, sample, segment)
        with (directory / "experiment.json").open("w", encoding="utf-8") as stream:
            json.dump(payload, stream, indent=2, allow_nan=False)
            stream.write("\n")
        for name in ("encoded.obu", "avm-output.y4m", "decoded.y4m", "psnr.log", "ssim.log",
                     "metrics.log", "experiment.json"):
            with (directory / name).open("r+b") as stream:
                os.fsync(stream.fileno())
        report["rows"].append(row)
        checkpoint(report, raw_report)
        print(f"{sample['id']} QP {qp}: verified {len(report['rows'])}/{len(points)}", flush=True)


def run_baseline(args):
    lock, manifest = load_lock(), load_manifest()
    selected = select_samples(manifest, args.sample)
    if args.profile == "baseline" and args.sample:
        raise ValueError("The baseline profile runs all samples; use smoke for a subset")
    tools, ffmpeg, provenance = run_provenance(args, lock)
    points = [(sample, sample["segments"][args.profile], qp) for sample in selected for qp in lock["qp"]]
    definition = {
        "schemaVersion": 1, "profile": PROFILE_IDS[args.profile], "corpusVersion": manifest["corpusVersion"],
        "codec": "av2", "provenance": provenance,
        "expectedPoints": [[sample["id"], qp] for sample, _, qp in points],
    }
    results = args.results.resolve()
    if not args.verify:
        results.mkdir(parents=True, exist_ok=args.resume)
    raw_report = results / "raw-report.json"
    with result_lock(results):
        if raw_report.exists() or args.verify:
            report = read_checkpoint(raw_report, definition, points, results, lock, args.verify)
        else:
            if any(path.name not in (".run.lock", "raw-report.tmp") for path in results.iterdir()):
                raise ValueError("Existing result files have no checkpoint")
            report = {**definition, "createdAt": datetime.now(timezone.utc).isoformat(), "complete": False, "rows": []}
            checkpoint(report, raw_report)
        if not report["complete"]:
            record_remaining(report, points, results, raw_report, args, tools, ffmpeg, lock)
            report["complete"] = True
            checkpoint(report, raw_report)
        print(f"Verified {len(report['rows'])}/{len(points)} points: {raw_report}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    parser.add_argument("--avm-workspace", type=Path, default=DEFAULT_CACHE / "avm")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--profile", choices=tuple(PROFILE_IDS), default="baseline")
    parser.add_argument("--sample", action="append", help="For smoke only, repeat to select multiple IDs")
    parser.add_argument("--results", type=Path, required=True, help="Directory for benchmark and checkpoint files")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--resume", action="store_true", help="Verify and reuse checkpointed points")
    mode.add_argument("--verify", action="store_true", help="Verify a complete benchmark without encoding")
    args = parser.parse_args()
    try:
        run_baseline(args)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"AV2 baseline failed: {error}\n")


if __name__ == "__main__":
    main()
