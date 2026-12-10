#!/usr/bin/env python3
"""Read-only media library quality auditor.

This tool deliberately does not call its score VMAF. VMAF is a full-reference
metric and cannot determine the absolute quality of a single library file.
Instead, this auditor ranks likely redownload candidates using transparent,
content-aware heuristics and optional no-reference FFmpeg measurements.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import contextlib
import csv
import datetime as dt
import hashlib
import html
import json
import math
import os
import re
import statistics
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any, Iterable

try:
    import fcntl
except ImportError:  # pragma: no cover - the scheduled auditor runs on Linux
    fcntl = None


VERSION = "1.6.0"
CACHE_COMPATIBLE_VERSIONS = {VERSION, "1.5.0", "1.4.0"}
VIDEO_EXTENSIONS = {
    ".3gp", ".avi", ".flv", ".m2ts", ".m4v", ".mkv", ".mov", ".mp4",
    ".mpeg", ".mpg", ".mts", ".ogm", ".ts", ".vob", ".webm", ".wmv",
}

# Matroska files can expose cover art as an ordinary video stream without the
# attached_pic disposition. Prefer a real motion codec whenever one exists;
# otherwise legitimate MJPEG/image-based video remains supported as fallback.
STILL_IMAGE_CODECS = {
    "apng", "bmp", "dpx", "exr", "gif", "jpeg2000", "mjpeg", "mjpeg_2000",
    "pam", "pbm", "pcx", "pgm", "png", "ppm", "qoi", "sgi", "targa", "tiff", "webp",
}

# Approximate compression efficiency relative to H.264. These are deliberately
# conservative and are used only to make bitrate-density comparisons fairer.
CODEC_EFFICIENCY = {
    "av1": 1.80,
    "hevc": 1.50,
    "h265": 1.50,
    "vp9": 1.45,
    "h264": 1.00,
    "avc": 1.00,
    "vc1": 0.78,
    "mpeg4": 0.72,
    "mpeg2video": 0.58,
    "mpeg1video": 0.45,
}

SOURCE_TIERS = [
    (re.compile(r"\b(remux)\b", re.I), "REMUX", 0, 0),
    (re.compile(r"\b(uhd[ ._-]?blu[ ._-]?ray|blu[ ._-]?ray[ ._-]?2160p)\b", re.I), "UHD Blu-ray", 0, 0),
    (re.compile(r"\b(blu[ ._-]?ray|bdrip|brrip)\b", re.I), "Blu-ray", 1, 0),
    (re.compile(r"\b(web[ ._-]?dl|webdl)\b", re.I), "WEB-DL", 3, 3),
    (re.compile(r"\b(web[ ._-]?rip|webrip)\b", re.I), "WEBRip", 8, 12),
    (re.compile(r"\b(hdtv|pdtv|dsr)\b", re.I), "HDTV", 11, 18),
    (re.compile(r"\b(dvd|dvdrip)\b", re.I), "DVD", 10, 12),
    (re.compile(r"\b(camrip|hdcam|telesync|\bts\b|telecine)\b", re.I), "CAM/TS", 35, 55),
]

CACHE_LOCK = threading.Lock()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Rank media files that may deserve a higher-quality source.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--root", action="append", default=[], help="Directory to scan; repeatable.")
    parser.add_argument("--file", action="append", default=[], help="Single media file; repeatable.")
    parser.add_argument(
        "--file-list",
        action="append",
        default=[],
        help="UTF-8 text file containing one media path per line; repeatable.",
    )
    parser.add_argument("--output-dir", default="quality-audit-report", help="Report and cache directory.")
    parser.add_argument("--cache-path", default="", help="Optional shared cache file (useful for isolated quick/deep run directories).")
    parser.add_argument("--ffprobe", default="ffprobe", help="Path to ffprobe.")
    parser.add_argument("--ffmpeg", default="ffmpeg", help="Path to ffmpeg.")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent ffprobe workers.")
    parser.add_argument("--deep-workers", type=int, default=1, help="Concurrent FFmpeg deep-analysis workers.")
    parser.add_argument("--deep", action="store_true", help="Run sampled block/blur analysis.")
    parser.add_argument(
        "--deep-min-priority", "--deep-max-priority",
        dest="deep_min_priority",
        type=int,
        default=60,
        help="Only deep-scan files whose preliminary redownload priority is at least this value; 0 scans all.",
    )
    parser.add_argument("--sample-count", type=int, default=3, help="Evenly distributed deep-analysis samples.")
    parser.add_argument("--deep-priority-limit", type=int, default=500, help="Maximum non-AV1 priority candidates per deep run; 0 means unlimited.")
    parser.add_argument("--sample-seconds", type=float, default=2.0, help="Seconds per deep-analysis sample.")
    parser.add_argument(
        "--av1-health",
        action="store_true",
        help="Gradually add existing AV1 files to deep no-reference health analysis.",
    )
    parser.add_argument(
        "--av1-health-limit",
        type=int,
        default=50,
        help="Maximum extra AV1 health candidates per run; 0 means unlimited.",
    )
    parser.add_argument("--timeout", type=int, default=90, help="ffprobe timeout in seconds.")
    parser.add_argument("--deep-timeout", type=int, default=300, help="FFmpeg timeout per sample in seconds.")
    parser.add_argument("--exclude", action="append", default=[], help="Case-insensitive path fragment to exclude.")
    parser.add_argument("--limit", type=int, default=0, help="Limit files for testing; 0 means unlimited.")
    parser.add_argument("--no-cache", action="store_true", help="Ignore cached results.")
    parser.add_argument("--refresh", action="store_true", help="Re-scan files even when cache entries are current.")
    return parser.parse_args()


def run_json(command: list[str], timeout: int) -> dict[str, Any]:
    completed = subprocess.run(
        command,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    if completed.returncode != 0:
        message = completed.stderr.strip()[-3000:] or f"exit code {completed.returncode}"
        raise RuntimeError(message)
    try:
        return json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Invalid JSON: {exc}") from exc


def parse_float(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
        return number if math.isfinite(number) else default
    except (TypeError, ValueError):
        return default


def parse_fraction(value: Any) -> float:
    text = str(value or "")
    if "/" in text:
        left, right = text.split("/", 1)
        denominator = parse_float(right)
        return parse_float(left) / denominator if denominator else 0.0
    return parse_float(text)


def int_or_zero(value: Any) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def stream_tag_number(stream: dict[str, Any], *names: str) -> int:
    tags = stream.get("tags") or {}
    lowered = {str(key).lower(): value for key, value in tags.items()}
    for name in names:
        number = int_or_zero(lowered.get(name.lower()))
        if number > 0:
            return number
    return 0


def infer_source_tier(path: str) -> tuple[str, int, int]:
    name = Path(path).stem
    for pattern, tier, quality_penalty, priority_bonus in SOURCE_TIERS:
        if pattern.search(name):
            return tier, quality_penalty, priority_bonus
    return "Onbekend", 5, 7


def infer_bit_depth(video: dict[str, Any]) -> int:
    explicit = int_or_zero(video.get("bits_per_raw_sample"))
    if explicit:
        return explicit
    pix_fmt = str(video.get("pix_fmt") or "").lower()
    match = re.search(r"(?:p|yuv\d+p)(\d{2})(?:le|be)?$", pix_fmt)
    if match:
        return int(match.group(1))
    profile = str(video.get("profile") or "").lower()
    if "12" in profile:
        return 12
    if "10" in profile:
        return 10
    return 8


def detect_hdr(video: dict[str, Any], frame_probe: dict[str, Any] | None = None) -> tuple[str, dict[str, bool]]:
    transfer = str(video.get("color_transfer") or "").lower()
    primaries = str(video.get("color_primaries") or "").lower()
    blob = json.dumps({"video": video, "frame": frame_probe or {}}, ensure_ascii=False).lower()
    dolby = bool(re.search(r"dolby[ ._-]?vision|\bdovi\b|\bdvhe\b|\bdvh1\b", blob))
    hdr10_plus = bool(re.search(r"hdr10\+|smpte[ ._-]?2094|hdr dynamic metadata", blob))
    mastering = "mastering display metadata" in blob
    content_light = "content light level metadata" in blob
    if dolby:
        hdr_type = "Dolby Vision"
    elif hdr10_plus:
        hdr_type = "HDR10+"
    elif transfer == "smpte2084":
        hdr_type = "HDR10"
    elif transfer == "arib-std-b67":
        hdr_type = "HLG"
    elif primaries == "bt2020":
        hdr_type = "BT.2020 onduidelijk"
    else:
        hdr_type = "SDR"
    return hdr_type, {
        "dolby_vision": dolby,
        "hdr10_plus": hdr10_plus,
        "mastering": mastering,
        "content_light": content_light,
    }


def playback_metadata(video: dict[str, Any], frame_probe: dict[str, Any] | None = None) -> dict[str, Any]:
    """Preserve measured DOVI configuration; never guess fallback from a filename."""
    records: list[dict[str, Any]] = []
    def visit(value: Any) -> None:
        if isinstance(value, dict):
            if "dv_profile" in value or "dv_bl_signal_compatibility_id" in value:
                records.append(value)
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)
    visit(video)
    visit(frame_probe or {})
    _, hdr = detect_hdr(video, frame_probe)
    result: dict[str, Any] = {"playback_metadata_version": 1, "dolby_vision": hdr["dolby_vision"] or bool(records), "dovi_metadata_conflict": False}
    for source, target in (("dv_profile", "dovi_profile"), ("dv_bl_signal_compatibility_id", "dovi_bl_signal_compatibility_id"), ("bl_present_flag", "dovi_bl_present_flag"), ("el_present_flag", "dovi_el_present_flag")):
        values = {record[source] for record in records if isinstance(record.get(source), int) and not isinstance(record[source], bool)}
        result[target] = next(iter(values)) if len(values) == 1 else None
        if len(values) > 1:
            result["dovi_metadata_conflict"] = True
    return result


def first_frame_probe(ffprobe: str, path: str, stream_index: int, timeout: int) -> dict[str, Any]:
    return run_json([
        ffprobe, "-v", "error", "-select_streams", str(stream_index), "-read_intervals", "0%+#1",
        "-show_frames", "-show_entries", "frame=side_data_list", "-of", "json", path,
    ], timeout)


def choose_video_stream(streams: list[dict[str, Any]]) -> dict[str, Any] | None:
    videos = [
        item for item in streams
        if item.get("codec_type") == "video"
        and not (item.get("disposition") or {}).get("attached_pic")
    ]
    motion_streams = [
        item for item in videos
        if str(item.get("codec_name") or "").lower() not in STILL_IMAGE_CODECS
    ]
    candidates = motion_streams or videos

    def rank(item: dict[str, Any]) -> tuple[int, float, int, int, int]:
        disposition = item.get("disposition") or {}
        duration = parse_float(item.get("duration"))
        frame_count = int_or_zero(item.get("nb_frames"))
        pixels = int_or_zero(item.get("width")) * int_or_zero(item.get("height"))
        return (
            1 if disposition.get("default") else 0,
            duration,
            frame_count,
            pixels,
            bitrate_from_stream(item),
        )

    return max(candidates, key=rank, default=None)


def bitrate_from_stream(stream: dict[str, Any]) -> int:
    return int_or_zero(stream.get("bit_rate")) or stream_tag_number(stream, "bps", "bps-eng", "bitrate")


def probe_file(ffprobe: str, path: str, timeout: int) -> dict[str, Any]:
    stat = os.stat(path)
    probe = run_json([
        ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", path,
    ], timeout)
    streams = probe.get("streams") or []
    video = choose_video_stream(streams)
    if video is None:
        raise RuntimeError("No usable video stream")

    fmt = probe.get("format") or {}
    duration = parse_float(video.get("duration")) or parse_float(fmt.get("duration"))
    total_bitrate = int_or_zero(fmt.get("bit_rate"))
    if total_bitrate <= 0 and duration > 0:
        total_bitrate = round(stat.st_size * 8 / duration)

    audio_streams = [item for item in streams if item.get("codec_type") == "audio"]
    subtitle_streams = [item for item in streams if item.get("codec_type") == "subtitle"]
    known_audio_bitrate = sum(bitrate_from_stream(item) for item in audio_streams)
    video_bitrate = bitrate_from_stream(video)
    if video_bitrate <= 0:
        video_bitrate = max(0, total_bitrate - known_audio_bitrate)
    if video_bitrate <= 0:
        video_bitrate = total_bitrate

    width = int_or_zero(video.get("width"))
    height = int_or_zero(video.get("height"))
    stream_index = int_or_zero(video.get("index"))
    fps = parse_fraction(video.get("avg_frame_rate")) or parse_fraction(video.get("r_frame_rate"))
    codec = str(video.get("codec_name") or "unknown").lower()
    efficiency = CODEC_EFFICIENCY.get(codec, 0.85)
    bppf = video_bitrate / (width * height * fps) if width and height and fps else 0.0
    equivalent_bppf = bppf * efficiency
    bit_depth = infer_bit_depth(video)

    transfer = str(video.get("color_transfer") or "").lower()
    primaries = str(video.get("color_primaries") or "").lower()
    needs_frame_probe = transfer in {"smpte2084", "arib-std-b67"} or primaries == "bt2020"
    frame_data: dict[str, Any] | None = None
    if needs_frame_probe:
        try:
            frame_data = first_frame_probe(ffprobe, path, stream_index, timeout)
        except Exception:
            frame_data = None
    hdr_type, hdr_metadata = detect_hdr(video, frame_data)

    max_channels = max((int_or_zero(item.get("channels")) for item in audio_streams), default=0)
    audio_codecs = sorted({str(item.get("codec_name") or "unknown") for item in audio_streams})
    default_audio = next((item for item in audio_streams if (item.get("disposition") or {}).get("default")), None)
    if default_audio is None and audio_streams:
        default_audio = audio_streams[0]

    tier, tier_penalty, tier_priority = infer_source_tier(path)
    result: dict[str, Any] = {
        "audit_version": VERSION,
        "path": path,
        "name": os.path.basename(path),
        "size_bytes": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "source_fingerprint": source_fingerprint(stat.st_size, stat.st_mtime_ns),
        "duration_seconds": round(duration, 3),
        "container": str(fmt.get("format_name") or ""),
        "video_stream_index": stream_index,
        "codec": codec,
        "profile": str(video.get("profile") or ""),
        "width": width,
        "height": height,
        "fps": round(fps, 3),
        "pix_fmt": str(video.get("pix_fmt") or ""),
        "bit_depth": bit_depth,
        "color_range": str(video.get("color_range") or ""),
        "color_space": str(video.get("color_space") or ""),
        "color_transfer": transfer,
        "color_primaries": primaries,
        "hdr_type": hdr_type,
        **playback_metadata(video, frame_data),
        "hdr_mastering_metadata": hdr_metadata["mastering"],
        "hdr_content_light_metadata": hdr_metadata["content_light"],
        "video_bitrate_bps": video_bitrate,
        "total_bitrate_bps": total_bitrate,
        "bppf": round(bppf, 6),
        "equivalent_h264_bppf": round(equivalent_bppf, 6),
        "source_tier": tier,
        "source_tier_penalty": tier_penalty,
        "source_tier_priority": tier_priority,
        "audio_streams": len(audio_streams),
        "audio_codecs": ", ".join(audio_codecs),
        "max_audio_channels": max_channels,
        "default_audio_codec": str((default_audio or {}).get("codec_name") or ""),
        "default_audio_bitrate_bps": bitrate_from_stream(default_audio or {}),
        "subtitle_streams": len(subtitle_streams),
        "interlaced_hint": str(video.get("field_order") or "progressive").lower() not in {"", "progressive", "unknown"},
        "deep_analyzed": False,
        "block_mean": None,
        "blur_mean": None,
        "probe_error": "",
    }
    score_result(result)
    return result


def add_reason(reasons: list[str], text: str) -> None:
    if text not in reasons:
        reasons.append(text)


def av1_cohort_key(result: dict[str, Any]) -> str:
    height = int_or_zero(result.get("height"))
    resolution = "2160p" if height > 1440 else "1440p" if height > 1080 else "1080p" if height > 720 else "720p" if height > 576 else "SD"
    fps = parse_float(result.get("fps"))
    frame_rate = "high-fps" if fps > 35 else "standard-fps"
    hdr = "HDR" if str(result.get("hdr_type") or "SDR") not in {"SDR", "Onbekend"} else "SDR"
    depth = f"{max(8, int_or_zero(result.get('bit_depth')))}-bit"
    return f"{resolution} · {hdr} · {depth} · {frame_rate}"


def assess_av1_health(result: dict[str, Any]) -> None:
    codec = str(result.get("codec") or "unknown").lower()
    if codec != "av1":
        result.update({
            "av1_health_status": "not-av1",
            "av1_health_mode": "not-applicable",
            "av1_health_confidence": "none",
            "av1_health_risk": 0,
            "av1_health_reasons": [],
        })
        return

    percentile = parse_float(result.get("av1_density_percentile"), math.nan)
    percentile_known = math.isfinite(percentile)
    cohort_size = int_or_zero(result.get("av1_cohort_size"))
    reasons: list[str] = []
    if result.get("probe_error"):
        status, confidence, risk = "technical-failure", "high", 100
        reasons.append("De technische bestandsanalyse kon niet worden voltooid")
    elif not result.get("deep_analyzed"):
        status, confidence, risk = "not-assessed", "low", 10
        reasons.append("Nog geen beeldsteekproeven op blokvorming en onscherpte uitgevoerd")
        if percentile_known and percentile <= 10:
            risk = 20
            reasons.append(f"Datadichtheid behoort tot de laagste {max(1, round(percentile))}% van {cohort_size} vergelijkbare AV1-bestanden; dit is alleen een selectiesignaal")
    elif str(result.get("deep_error") or "").strip():
        status, confidence, risk = "technical-failure", "high", 95
        reasons.append("Een of meer beeldsteekproeven konden niet foutloos worden gedecodeerd")
    else:
        block = parse_float(result.get("block_mean"), math.nan)
        blur = parse_float(result.get("blur_mean"), math.nan)
        block_strong = math.isfinite(block) and block >= 1.18
        blur_strong = math.isfinite(blur) and blur >= 18
        block_moderate = math.isfinite(block) and block >= 1.10
        blur_moderate = math.isfinite(blur) and blur >= 13
        very_low_density = percentile_known and percentile <= 3
        low_density = percentile_known and percentile <= 10
        if block_strong:
            reasons.append("Steekproeven tonen een sterke aanwijzing voor zichtbare blokvorming")
        elif block_moderate:
            reasons.append("Steekproeven tonen mogelijk wat blokvorming")
        if blur_strong:
            reasons.append("Steekproeven zijn opvallend zacht; artistieke zachtheid blijft mogelijk")
        elif blur_moderate:
            reasons.append("Steekproeven lijken wat zacht; dit kan ook bij de inhoud horen")
        if low_density:
            reasons.append(f"Datadichtheid ligt in de laagste {max(1, round(percentile))}% van {cohort_size} technisch vergelijkbare AV1-bestanden")

        if (block_strong and blur_strong) or ((block_strong or blur_strong) and very_low_density):
            status, confidence, risk = "probable-loss", "high", 80
            reasons.append("Meerdere onafhankelijke signalen wijzen samen op waarschijnlijk kwaliteitsverlies")
        elif block_strong or blur_strong or (block_moderate and blur_moderate) or (low_density and (block_moderate or blur_moderate)):
            status, confidence, risk = "inspect", "medium", 55
            reasons.append("Een korte visuele controle van moeilijke scènes wordt aanbevolen")
        else:
            status, confidence, risk = "no-anomalies", "medium", 5
            reasons.append("In de gemeten steekproeven zijn geen opvallende afwijkingen gevonden")

    result.update({
        "av1_health_status": status,
        "av1_health_mode": "no-reference",
        "av1_health_confidence": confidence,
        "av1_health_risk": risk,
        "av1_health_reasons": reasons,
    })


def enrich_av1_health(results: list[dict[str, Any]]) -> None:
    cohorts: dict[str, list[dict[str, Any]]] = {}
    for result in results:
        result["audit_version"] = VERSION
        if str(result.get("codec") or "").lower() == "av1" and not result.get("probe_error"):
            key = av1_cohort_key(result)
            result["av1_health_cohort"] = key
            cohorts.setdefault(key, []).append(result)

    for members in cohorts.values():
        usable = [item for item in members if parse_float(item.get("equivalent_h264_bppf")) > 0]
        usable.sort(key=lambda item: parse_float(item.get("equivalent_h264_bppf")))
        size = len(usable)
        rank_groups: dict[float, list[int]] = {}
        for index, item in enumerate(usable):
            rank_groups.setdefault(parse_float(item.get("equivalent_h264_bppf")), []).append(index)
        for item in usable:
            positions = rank_groups[parse_float(item.get("equivalent_h264_bppf"))]
            average_index = statistics.mean(positions)
            item["av1_cohort_size"] = size
            item["av1_density_percentile"] = round(((average_index + 0.5) / size) * 100, 1) if size >= 8 else None
        for item in members:
            item["av1_cohort_size"] = size
            if parse_float(item.get("equivalent_h264_bppf")) <= 0:
                item["av1_density_percentile"] = None

    for result in results:
        assess_av1_health(result)


def score_result(result: dict[str, Any]) -> None:
    if result.get("probe_error"):
        result.update({
            "quality_score": 0,
            "redownload_priority": 100,
            "priority_label": "KRITIEK",
            "source_confidence": "low",
            "recommendation": "Bestand herstellen of opnieuw downloaden",
            "reasons": f"Analyse mislukt: {result['probe_error']}",
        })
        return

    quality = 100.0
    priority_bonus = float(result.get("source_tier_priority") or 0)
    reasons: list[str] = []
    eq_bppf = parse_float(result.get("equivalent_h264_bppf"))

    if eq_bppf <= 0:
        quality -= 18
        add_reason(reasons, "Videobitrate kon niet betrouwbaar worden bepaald")
    elif eq_bppf < 0.020:
        quality -= 32
        priority_bonus += 18
        add_reason(reasons, f"Extreem lage codec-genormaliseerde bitrate ({eq_bppf:.3f} bpp/f)")
    elif eq_bppf < 0.030:
        quality -= 23
        priority_bonus += 12
        add_reason(reasons, f"Zeer lage codec-genormaliseerde bitrate ({eq_bppf:.3f} bpp/f)")
    elif eq_bppf < 0.040:
        quality -= 15
        priority_bonus += 7
        add_reason(reasons, f"Lage codec-genormaliseerde bitrate ({eq_bppf:.3f} bpp/f)")
    elif eq_bppf < 0.055:
        quality -= 8
        add_reason(reasons, f"Krappe codec-genormaliseerde bitrate ({eq_bppf:.3f} bpp/f)")
    elif eq_bppf < 0.075:
        quality -= 3

    release_name = str(result.get("name") or "").lower()
    looks_like_lossy_encode = bool(re.search(r"(?:^|[ ._-])(x?26[45]|h\.?26[45]|av1)(?:[ ._-]|$)", release_name))
    is_remux = bool(re.search(r"(?:^|[ ._-])remux(?:[ ._-]|$)", release_name))
    if eq_bppf > 0 and eq_bppf < 0.055 and looks_like_lossy_encode and not is_remux:
        quality -= 8
        priority_bonus += 15
        add_reason(reasons, "Reeds gecomprimeerde encode met krappe bitrate; generatieverlies mogelijk")

    tier_penalty = float(result.get("source_tier_penalty") or 0)
    quality -= tier_penalty
    tier = result.get("source_tier")
    if tier in {"WEBRip", "HDTV", "DVD", "CAM/TS"}:
        add_reason(reasons, f"Lagere brontier volgens bestandsnaam: {tier}")
    elif tier == "Onbekend":
        add_reason(reasons, "Brontier niet herkenbaar in bestandsnaam")

    height = int_or_zero(result.get("height"))
    width = int_or_zero(result.get("width"))
    if height and height <= 480:
        quality -= 14
        priority_bonus += 12
        add_reason(reasons, f"Lage resolutie ({width}×{height}); controleer of een HD-bron bestaat")
    elif height and height <= 576:
        quality -= 10
        priority_bonus += 8
        add_reason(reasons, f"SD-resolutie ({width}×{height}); controleer beschikbare bron")
    elif height and height <= 720:
        quality -= 5
        priority_bonus += 4
        add_reason(reasons, f"Alleen {height}p")

    hdr_type = str(result.get("hdr_type") or "SDR")
    bit_depth = int_or_zero(result.get("bit_depth"))
    if hdr_type in {"HDR10", "HDR10+", "Dolby Vision", "HLG"} and bit_depth < 10:
        quality -= 30
        priority_bonus += 25
        add_reason(reasons, f"{hdr_type} is slechts {bit_depth}-bit")
    if hdr_type == "HDR10" and not result.get("hdr_mastering_metadata"):
        quality -= 8
        priority_bonus += 5
        add_reason(reasons, "HDR10 zonder gedetecteerde mastering-displaymetadata")
    if hdr_type == "BT.2020 onduidelijk":
        quality -= 12
        priority_bonus += 8
        add_reason(reasons, "BT.2020 met onduidelijke HDR-transferfunctie")

    if result.get("interlaced_hint"):
        quality -= 7
        priority_bonus += 3
        add_reason(reasons, "Interlaced videostream")

    max_channels = int_or_zero(result.get("max_audio_channels"))
    if max_channels == 0:
        quality -= 12
        priority_bonus += 7
        add_reason(reasons, "Geen audiostream gevonden")
    elif max_channels == 1:
        quality -= 4
        add_reason(reasons, "Alleen mono-audio")

    block_mean = result.get("block_mean")
    blur_mean = result.get("blur_mean")
    if isinstance(block_mean, (int, float)) and math.isfinite(block_mean):
        if block_mean >= 1.18:
            quality -= 7
            priority_bonus += 4
            add_reason(reasons, f"Sterke blocking-indicatie in steekproeven ({block_mean:.3f}; inhoudsafhankelijk)")
        elif block_mean >= 1.10:
            quality -= 3
            add_reason(reasons, f"Mogelijke blocking in steekproeven ({block_mean:.3f}; handmatig controleren)")
    if isinstance(blur_mean, (int, float)) and math.isfinite(blur_mean):
        if blur_mean >= 18:
            quality -= 6
            priority_bonus += 3
            add_reason(reasons, f"Hoge blur-indicatie in steekproeven ({blur_mean:.2f}; kan artistiek zijn)")
        elif blur_mean >= 13:
            quality -= 3
            add_reason(reasons, f"Mogelijke zachtheid/blur ({blur_mean:.2f}; handmatig controleren)")

    quality = max(0, min(100, round(quality)))
    # Several moderate warnings should enter the manual-review queue instead
    # of disappearing behind a deceptively high descriptive quality score.
    priority = max(0, min(100, round((100 - quality) * 1.6 + priority_bonus)))
    if priority >= 80:
        label = "ZEER HOOG"
        recommendation = "Eerst opnieuw zoeken/downloaden; handmatige beeldcontrole aanbevolen"
    elif priority >= 60:
        label = "HOOG"
        recommendation = "Waarschijnlijk opnieuw zoeken; eerst enkele scènes controleren"
    elif priority >= 40:
        label = "MIDDEL"
        recommendation = "Handmatig controleren en vergelijken met beschikbare releases"
    elif priority >= 20:
        label = "LAAG"
        recommendation = "Geen dringende actie; alleen upgraden als een aantoonbaar betere bron bestaat"
    else:
        label = "GEEN"
        recommendation = "Geen duidelijke reden om opnieuw te downloaden"

    result["quality_score"] = quality
    result["redownload_priority"] = priority
    result["priority_label"] = label
    # Evidence coverage is deliberately independent from the risk score.  A high
    # risk score describes the source; confidence describes how complete the
    # observation is.  Keeping both axes separate prevents circular decisions.
    essential_metadata_complete = (
        not str(result.get("probe_error") or "").strip()
        and str(result.get("codec") or "unknown").lower() != "unknown"
        and parse_float(result.get("width")) > 0
        and parse_float(result.get("height")) > 0
        and parse_float(result.get("duration_seconds")) > 0
        and parse_float(result.get("video_bitrate_bps")) > 0
    )
    if not essential_metadata_complete:
        evidence_confidence = "low"
    elif result.get("deep_analyzed") is True and (
        isinstance(result.get("block_mean"), (int, float))
        or isinstance(result.get("blur_mean"), (int, float))
    ):
        evidence_confidence = "high"
    else:
        evidence_confidence = "medium"
    result["source_confidence"] = evidence_confidence
    result["recommendation"] = recommendation
    result["reasons"] = "; ".join(reasons) if reasons else "Geen duidelijke technische waarschuwingen"


def deep_measure(ffmpeg: str, result: dict[str, Any], sample_count: int, sample_seconds: float, timeout: int) -> dict[str, Any]:
    duration = parse_float(result.get("duration_seconds"))
    if duration <= sample_seconds + 2:
        positions = [0.0]
    else:
        positions = [duration * (index + 1) / (sample_count + 1) for index in range(sample_count)]
    block_values: list[float] = []
    blur_values: list[float] = []
    errors: list[str] = []
    for position in positions:
        command = [
            ffmpeg, "-hide_banner", "-nostdin", "-ss", f"{max(0, position):.3f}", "-i", result["path"],
            "-t", f"{sample_seconds:.3f}", "-map", f"0:{int_or_zero(result.get('video_stream_index'))}", "-vf", "blockdetect,blurdetect",
            "-an", "-sn", "-dn", "-f", "null", "NUL" if os.name == "nt" else "/dev/null",
        ]
        try:
            completed = subprocess.run(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
                check=False,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            text = completed.stderr
            block_match = re.findall(r"block mean:\s*([0-9.+-]+)", text, flags=re.I)
            blur_match = re.findall(r"blur mean:\s*([0-9.+-]+|nan)", text, flags=re.I)
            if block_match:
                value = parse_float(block_match[-1], math.nan)
                if math.isfinite(value):
                    block_values.append(value)
            if blur_match:
                value = parse_float(blur_match[-1], math.nan)
                if math.isfinite(value):
                    blur_values.append(value)
            if completed.returncode != 0:
                errors.append(f"sample {position:.1f}s: exit {completed.returncode}")
        except subprocess.TimeoutExpired:
            errors.append(f"sample {position:.1f}s: timeout")
        except Exception as exc:
            errors.append(f"sample {position:.1f}s: {exc}")

    result["deep_analyzed"] = True
    result["deep_sample_count"] = len(positions)
    result["deep_sample_seconds"] = round(sample_seconds, 3)
    result["block_mean"] = round(statistics.mean(block_values), 6) if block_values else None
    result["blur_mean"] = round(statistics.mean(blur_values), 6) if blur_values else None
    result["deep_error"] = "; ".join(errors)
    score_result(result)
    return result


def cache_key(path: str) -> str:
    return hashlib.sha256(os.path.normcase(os.path.abspath(path)).encode("utf-8", "surrogatepass")).hexdigest()


def source_fingerprint(size_bytes: int, mtime_ns: int) -> str:
    """Stable identity for the exact file generation observed by the scanner."""
    return hashlib.sha256(f"{size_bytes}:{mtime_ns}".encode("ascii")).hexdigest()


def revalidate_result_generations(results: list[dict[str, Any]]) -> int:
    """Fail closed when a file changes after probing but before publication."""
    changed = 0
    for result in results:
        path = str(result.get("path") or "")
        expected = str(result.get("source_fingerprint") or "")
        try:
            stat = os.stat(path)
            current = source_fingerprint(stat.st_size, stat.st_mtime_ns)
        except OSError:
            current = ""
        if expected and current == expected:
            result["generation_stale"] = False
            continue
        changed += 1
        result["generation_stale"] = True
        detail = "Bestand gewijzigd tijdens de audit; deze meting hoort bij een oudere bestandsgeneratie."
        prior = str(result.get("probe_error") or "").strip()
        if detail not in prior:
            result["probe_error"] = f"{prior}; {detail}" if prior else detail
    return changed


def load_cache(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


@contextlib.contextmanager
def process_cache_lock(path: Path) -> Iterable[None]:
    lock_path = path.with_suffix(path.suffix + ".lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+", encoding="utf-8") as handle:
        if fcntl is not None:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            if fcntl is not None:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def merge_cache_entries(current: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    current_generation = (int_or_zero(current.get("mtime_ns")), int_or_zero(current.get("size_bytes")))
    incoming_generation = (int_or_zero(incoming.get("mtime_ns")), int_or_zero(incoming.get("size_bytes")))
    if incoming_generation > current_generation:
        return incoming
    if incoming_generation < current_generation:
        return current
    if current.get("deep_analyzed") and not incoming.get("deep_analyzed"):
        if incoming.get("playback_metadata_version") == 1:
            playback_keys = {"audit_version", "playback_metadata_version", "dolby_vision", "dovi_profile", "dovi_bl_signal_compatibility_id", "dovi_bl_present_flag", "dovi_el_present_flag", "dovi_metadata_conflict", "color_transfer", "color_primaries", "bit_depth", "codec"}
            return {**current, **{key: value for key, value in incoming.items() if key in playback_keys}}
        return current
    return {**current, **incoming}


def save_cache(path: Path, cache: dict[str, dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with CACHE_LOCK:
        with process_cache_lock(path):
            merged = load_cache(path)
            for key, incoming in cache.items():
                current = merged.get(key)
                merged[key] = incoming if current is None else merge_cache_entries(current, incoming)
            fd, temp_name = tempfile.mkstemp(prefix="quality-cache-", suffix=".json", dir=path.parent)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as handle:
                    json.dump(merged, handle, ensure_ascii=False, separators=(",", ":"))
                os.replace(temp_name, path)
                cache.clear()
                cache.update(merged)
            finally:
                if os.path.exists(temp_name):
                    os.unlink(temp_name)


def discover_files(roots: Iterable[str], files: Iterable[str], excludes: list[str], limit: int) -> list[str]:
    excluded = [item.lower() for item in excludes if item]
    found: list[str] = []
    seen: set[str] = set()

    def add(path: str) -> bool:
        absolute = os.path.abspath(path)
        key = os.path.normcase(absolute)
        if key in seen or Path(absolute).suffix.lower() not in VIDEO_EXTENSIONS:
            return False
        if any(fragment in absolute.lower() for fragment in excluded):
            return False
        if not os.path.isfile(absolute):
            return False
        seen.add(key)
        found.append(absolute)
        return bool(limit and len(found) >= limit)

    for file_name in files:
        if add(file_name):
            return found
    for root in roots:
        for directory, dir_names, file_names in os.walk(root):
            dir_names[:] = [name for name in dir_names if not any(fragment in os.path.join(directory, name).lower() for fragment in excluded)]
            for file_name in file_names:
                if add(os.path.join(directory, file_name)):
                    return found
    return found


def read_file_lists(paths: Iterable[str]) -> list[str]:
    files: list[str] = []
    for path in paths:
        list_path = Path(path)
        if not list_path.is_file():
            raise FileNotFoundError(f"Media file list does not exist: {path}")
        files.extend(
            line.strip()
            for line in list_path.read_text(encoding="utf-8-sig").splitlines()
            if line.strip()
        )
    return files


def human_size(value: Any) -> str:
    size = parse_float(value)
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if abs(size) < 1024 or unit == "TiB":
            return f"{size:.2f} {unit}"
        size /= 1024
    return f"{size:.2f} TiB"


def format_mbps(value: Any) -> str:
    number = parse_float(value)
    return f"{number / 1_000_000:.2f}" if number else ""


CSV_FIELDS = [
    "redownload_priority", "priority_label", "source_confidence", "quality_score", "name", "path", "source_tier",
    "playback_metadata_version", "dolby_vision", "dovi_profile", "dovi_bl_signal_compatibility_id", "dovi_bl_present_flag", "dovi_el_present_flag", "dovi_metadata_conflict", "color_transfer", "color_primaries",
    "codec", "profile", "width", "height", "fps", "bit_depth", "hdr_type", "video_bitrate_mbps",
    "total_bitrate_mbps", "equivalent_h264_bppf", "size", "duration_seconds", "audio_codecs",
    "max_audio_channels", "subtitle_streams", "deep_analyzed", "block_mean", "blur_mean",
    "av1_health_status", "av1_health_confidence", "av1_health_risk", "av1_health_cohort",
    "av1_cohort_size", "av1_density_percentile", "av1_health_reasons",
    "recommendation", "reasons", "probe_error",
]


def neutralize_spreadsheet_formula(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    if re.match(r"^(?:[=+\-@\t\r]|\s+[=+\-@])", value):
        return "'" + value
    return value


def spreadsheet_safe_row(row: dict[str, Any]) -> dict[str, Any]:
    return {key: neutralize_spreadsheet_formula(value) for key, value in row.items()}


def export_rows(results: list[dict[str, Any]], output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    sorted_results = sorted(results, key=lambda item: (-int_or_zero(item.get("redownload_priority")), str(item.get("path")).lower()))
    enriched: list[dict[str, Any]] = []
    for result in sorted_results:
        row = dict(result)
        row["video_bitrate_mbps"] = format_mbps(result.get("video_bitrate_bps"))
        row["total_bitrate_mbps"] = format_mbps(result.get("total_bitrate_bps"))
        row["size"] = human_size(result.get("size_bytes"))
        enriched.append(row)

    csv_path = output_dir / "library-quality-audit.csv"
    with csv_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(spreadsheet_safe_row(row) for row in enriched)

    json_path = output_dir / "library-quality-audit.json"
    json_path.write_text(json.dumps(sorted_results, ensure_ascii=False, indent=2), encoding="utf-8")

    candidates = [item for item in enriched if int_or_zero(item.get("redownload_priority")) >= 60]
    candidate_path = output_dir / "redownload-candidates.csv"
    with candidate_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(spreadsheet_safe_row(row) for row in candidates)

    counts = {label: sum(1 for item in enriched if item.get("priority_label") == label) for label in ["ZEER HOOG", "HOOG", "MIDDEL", "LAAG", "GEEN", "KRITIEK"]}
    generated = dt.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %Z")
    rows_html = []
    for row in enriched:
        priority = int_or_zero(row.get("redownload_priority"))
        css = "critical" if priority >= 80 else "high" if priority >= 60 else "medium" if priority >= 40 else "low" if priority >= 20 else "none"
        search_blob = " ".join(str(row.get(key, "")) for key in ("name", "path", "source_tier", "codec", "hdr_type", "reasons")).lower()
        rows_html.append(
            f'<tr class="{css}" data-priority="{priority}" data-search="{html.escape(search_blob, quote=True)}">'
            f'<td>{priority}</td><td>{html.escape(str(row.get("priority_label", "")))}</td>'
            f'<td>{int_or_zero(row.get("quality_score"))}</td>'
            f'<td class="name" title="{html.escape(str(row.get("path", "")), quote=True)}">{html.escape(str(row.get("name", "")))}</td>'
            f'<td>{html.escape(str(row.get("source_tier", "")))}</td>'
            f'<td>{html.escape(str(row.get("codec", "")))}</td>'
            f'<td>{int_or_zero(row.get("width"))}×{int_or_zero(row.get("height"))}</td>'
            f'<td>{int_or_zero(row.get("bit_depth"))}-bit / {html.escape(str(row.get("hdr_type", "")))}</td>'
            f'<td>{html.escape(str(row.get("video_bitrate_mbps", "")))}</td>'
            f'<td>{parse_float(row.get("equivalent_h264_bppf")):.3f}</td>'
            f'<td>{html.escape(str(row.get("block_mean") if row.get("block_mean") is not None else ""))}</td>'
            f'<td>{html.escape(str(row.get("blur_mean") if row.get("blur_mean") is not None else ""))}</td>'
            f'<td class="reasons">{html.escape(str(row.get("reasons", "")))}</td>'
            f'</tr>'
        )

    report_html = f"""<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Library Quality Audit</title>
<style>
:root{{--bg:#0d1117;--panel:#161b22;--text:#e6edf3;--muted:#8b949e;--line:#30363d;--accent:#58a6ff}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--bg);color:var(--text);font:14px system-ui,sans-serif}}
main{{max-width:1800px;margin:auto;padding:24px}} h1{{margin:0 0 6px}} .note{{color:var(--muted);max-width:1000px}}
.cards{{display:flex;flex-wrap:wrap;gap:10px;margin:20px 0}} .card{{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px 16px;min-width:125px}}
.card b{{font-size:22px;display:block}} .controls{{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0}}
input,select{{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:9px}}
input{{min-width:360px}} .table-wrap{{overflow:auto;border:1px solid var(--line);border-radius:8px}}
table{{border-collapse:collapse;width:100%;min-width:1450px}} th,td{{padding:8px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}}
th{{position:sticky;top:0;background:#21262d;cursor:pointer;white-space:nowrap}} tr:hover{{background:#1c2128}}
tr.critical td:first-child,tr.high td:first-child{{color:#ff7b72;font-weight:700}} tr.medium td:first-child{{color:#d29922;font-weight:700}}
tr.low td:first-child{{color:#79c0ff}} tr.none td:first-child{{color:#56d364}} td.name{{max-width:340px}} td.reasons{{min-width:320px}}
a{{color:var(--accent)}}
</style></head><body><main>
<h1>Library Quality Audit</h1>
<p class="note">Gegenereerd {html.escape(generated)}. Dit is een transparante prioriteitenlijst, geen absolute VMAF-score. Een hoge prioriteit betekent: waarschijnlijk zinvol om een betere release te zoeken en vervolgens enkele scènes handmatig te vergelijken.</p>
<div class="cards"><div class="card"><b>{len(enriched)}</b>bestanden</div>
<div class="card"><b>{counts.get('KRITIEK',0)+counts.get('ZEER HOOG',0)}</b>zeer hoog/kritiek</div>
<div class="card"><b>{counts.get('HOOG',0)}</b>hoog</div><div class="card"><b>{counts.get('MIDDEL',0)}</b>middel</div>
<div class="card"><b>{sum(1 for item in enriched if item.get('deep_analyzed'))}</b>deep gescand</div></div>
<div class="controls"><input id="search" placeholder="Zoek titel, pad, codec of reden…"><select id="minimum"><option value="0">Alle prioriteiten</option><option value="20">Minimaal laag</option><option value="40">Minimaal middel</option><option value="60">Minimaal hoog</option><option value="80">Minimaal zeer hoog</option></select><span id="visible"></span></div>
<div class="table-wrap"><table id="audit"><thead><tr><th>Prioriteit</th><th>Label</th><th>Heuristiek</th><th>Bestand</th><th>Bron</th><th>Codec</th><th>Resolutie</th><th>Beeld</th><th>Video Mbps</th><th>Eq. bpp/f</th><th>Blocking</th><th>Blur</th><th>Redenen</th></tr></thead><tbody>
{''.join(rows_html)}</tbody></table></div>
<p class="note">CSV: library-quality-audit.csv · Kandidaten: redownload-candidates.csv · Volledige data: library-quality-audit.json</p>
</main><script>
const rows=[...document.querySelectorAll('#audit tbody tr')],search=document.querySelector('#search'),minimum=document.querySelector('#minimum'),visible=document.querySelector('#visible');
function filter(){{const q=search.value.toLowerCase(),min=+minimum.value;let n=0;for(const row of rows){{const show=(+row.dataset.priority>=min)&&row.dataset.search.includes(q);row.hidden=!show;if(show)n++}}visible.textContent=`${{n}} zichtbaar`;}}
search.addEventListener('input',filter);minimum.addEventListener('change',filter);filter();
</script></body></html>"""
    (output_dir / "library-quality-audit.html").write_text(report_html, encoding="utf-8")


def error_result(path: str, exc: Exception) -> dict[str, Any]:
    try:
        stat = os.stat(path)
        size = stat.st_size
        mtime = stat.st_mtime_ns
    except OSError:
        size, mtime = 0, 0
    result = {
        "audit_version": VERSION,
        "path": path,
        "name": os.path.basename(path),
        "size_bytes": size,
        "mtime_ns": mtime,
        "source_fingerprint": source_fingerprint(size, mtime),
        "probe_error": str(exc)[:2000],
        "deep_analyzed": False,
    }
    score_result(result)
    return result


def main() -> int:
    args = parse_args()
    if not args.root and not args.file and not args.file_list:
        print("Specify at least one --root, --file or --file-list.", file=sys.stderr)
        return 2
    if args.workers < 1 or args.deep_workers < 1 or args.sample_count < 1:
        print("Worker and sample counts must be positive.", file=sys.stderr)
        return 2

    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    cache_path = Path(args.cache_path).resolve() if args.cache_path else output_dir / "audit-cache.json"
    cache = {} if args.no_cache else load_cache(cache_path)
    try:
        requested_files = [*args.file, *read_file_lists(args.file_list)]
    except OSError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    files = discover_files(args.root, requested_files, args.exclude, args.limit)
    if not files:
        print("No supported video files found.", file=sys.stderr)
        return 1

    print(f"Found {len(files)} video file(s). Metadata scan with {args.workers} worker(s).")
    results: list[dict[str, Any]] = []
    pending: list[str] = []
    for path in files:
        key = cache_key(path)
        cached = cache.get(key)
        try:
            stat = os.stat(path)
            valid = (
                cached
                and cached.get("audit_version") in CACHE_COMPATIBLE_VERSIONS
                and cached.get("playback_metadata_version") == 1
                and cached.get("size_bytes") == stat.st_size
                and cached.get("mtime_ns") == stat.st_mtime_ns
            )
        except OSError:
            valid = False
        if valid and not args.refresh:
            snapshot = dict(cached)
            snapshot.setdefault("source_fingerprint", source_fingerprint(stat.st_size, stat.st_mtime_ns))
            results.append(snapshot)
        else:
            pending.append(path)

    completed_count = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as executor:
        futures = {executor.submit(probe_file, args.ffprobe, path, args.timeout): path for path in pending}
        for future in concurrent.futures.as_completed(futures):
            path = futures[future]
            try:
                result = future.result()
            except Exception as exc:
                result = error_result(path, exc)
            results.append(result)
            cache[cache_key(path)] = result
            completed_count += 1
            if completed_count % 25 == 0:
                save_cache(cache_path, cache)
                print(f"  metadata {completed_count}/{len(pending)}")
    if pending and not args.no_cache:
        save_cache(cache_path, cache)

    changed_during_scan = revalidate_result_generations(results)
    if changed_during_scan:
        print(f"Generation guard rejected {changed_during_scan} file(s) changed during the audit.")
    enrich_av1_health(results)

    if args.deep:
        threshold = max(0, min(100, args.deep_min_priority))
        priority_candidates = [
            item for item in results
            if not item.get("probe_error")
            and not item.get("deep_analyzed")
            and int_or_zero(item.get("redownload_priority")) >= threshold
        ]
        priority_candidates.sort(key=lambda item: (
            -int_or_zero(item.get("redownload_priority")),
            str(item.get("path")).lower(),
        ))
        if args.deep_priority_limit > 0:
            priority_candidates = priority_candidates[:args.deep_priority_limit]
        candidate_paths = {str(item.get("path")) for item in priority_candidates}
        av1_candidates: list[dict[str, Any]] = []
        if args.av1_health:
            av1_candidates = [
                item for item in results
                if str(item.get("codec") or "").lower() == "av1"
                and not item.get("probe_error")
                and not item.get("deep_analyzed")
                and str(item.get("path")) not in candidate_paths
            ]
            av1_candidates.sort(key=lambda item: (
                -int_or_zero(item.get("av1_health_risk")),
                -int_or_zero(item.get("redownload_priority")),
                str(item.get("path")).lower(),
            ))
            if args.av1_health_limit > 0:
                av1_candidates = av1_candidates[:args.av1_health_limit]
        candidates = [*priority_candidates, *av1_candidates]
        print(f"Deep scan for {len(candidates)} candidate(s) with {args.deep_workers} worker(s).")
        deep_done = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.deep_workers) as executor:
            futures = {
                executor.submit(deep_measure, args.ffmpeg, item, args.sample_count, args.sample_seconds, args.deep_timeout): item
                for item in candidates
            }
            for future in concurrent.futures.as_completed(futures):
                original = futures[future]
                try:
                    updated = future.result()
                except Exception as exc:
                    updated = original
                    updated["deep_analyzed"] = True
                    updated["deep_error"] = str(exc)[:2000]
                cache[cache_key(updated["path"])] = updated
                deep_done += 1
                print(f"  deep {deep_done}/{len(candidates)}: {updated['name']}")
                if deep_done % 25 == 0 and not args.no_cache:
                    save_cache(cache_path, cache)
        if candidates and not args.no_cache:
            save_cache(cache_path, cache)

    final_generation_changes = revalidate_result_generations(results)
    if final_generation_changes:
        print(f"Final generation guard rejected {final_generation_changes} file(s) changed before publication.")
    enrich_av1_health(results)
    if not args.no_cache:
        for result in results:
            cache[cache_key(str(result["path"]))] = result
        save_cache(cache_path, cache)

    export_rows(results, output_dir)
    print(f"Report: {output_dir / 'library-quality-audit.html'}")
    print(f"CSV:    {output_dir / 'library-quality-audit.csv'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
