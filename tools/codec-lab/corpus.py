"""Materialize and verify the versioned, public Codec Lab corpus."""

import argparse
from fractions import Fraction
import hashlib
import json
import lzma
from pathlib import Path
import re
import subprocess
import tempfile


LAB = Path(__file__).resolve().parent
DEFAULT_CACHE = LAB / ".cache"
XIPH = "https://media.xiph.org/video/derf/"
PUBLIC_DOMAIN_SOURCES = {
    "four-people": "FourPeople_1280x720_60.y4m",
    "johnny": "Johnny_1280x720_60.y4m",
    "kristen-and-sara": "KristenAndSara_1280x720_60.y4m",
    "vidyo-1": "vidyo1_720p_60fps.y4m",
    "vidyo-3": "vidyo3_720p_60fps.y4m",
    "vidyo-4": "vidyo4_720p_60fps.y4m",
}
BBB_SOURCE = "big_buck_bunny_360p24.y4m.xz"
BBB_LICENSE = "https://peach.blender.org/about/"
FORMATS = {
    "420": ("yuv420p", 8),
    "420jpeg": ("yuv420p", 8),
    "420mpeg2": ("yuv420p", 8),
    "420p10": ("yuv420p10le", 10),
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_provenance(sample):
    sample_id = sample["id"]
    if sample_id == "big-buck-bunny":
        expected = (BBB_SOURCE, "CC-BY-3.0", BBB_LICENSE)
        if sample["attribution"] != "(c) copyright 2008, Blender Foundation / www.bigbuckbunny.org":
            raise ValueError(f"{sample_id}: attribution is missing or changed")
    elif sample_id in PUBLIC_DOMAIN_SOURCES:
        expected = (PUBLIC_DOMAIN_SOURCES[sample_id], "public-domain", XIPH)
    else:
        raise ValueError(f"Unknown sample: {sample_id}")
    filename, license_name, license_uri = expected
    if (sample["sourceUri"], sample["license"], sample["licenseUri"]) != (
        f"{XIPH}y4m/{filename}", license_name, license_uri
    ):
        raise ValueError(f"{sample_id}: source or license differs from reviewed provenance")


def load_manifest():
    manifest = json.loads((LAB / "corpus.json").read_text(encoding="utf-8"))
    if manifest["schemaVersion"] != 1 or manifest["corpusVersion"] != 1:
        raise ValueError("Unsupported corpus manifest version")
    seen = set()
    for sample in manifest["samples"]:
        check_provenance(sample)
        if sample["id"] in seen:
            raise ValueError(f"Duplicate sample: {sample['id']}")
        seen.add(sample["id"])
        if (
            not sample["title"].strip()
            or not sample["tags"]
            or sample["width"] <= 0
            or sample["height"] <= 0
            or sample["chromaSubsampling"] != "4:2:0"
            or (sample["pixelFormat"], sample["bitDepth"]) not in FORMATS.values()
            or FORMATS.get(sample["chromaLocation"]) != (sample["pixelFormat"], sample["bitDepth"])
            or sample["dynamicRange"] != "sdr"
            or set(sample["color"]) != {"primaries", "transfer", "matrix", "range"}
        ):
            raise ValueError(f"{sample['id']}: invalid sample metadata")
        fps = Fraction(sample["frameRate"])
        for profile in ("baseline", "smoke"):
            segment = sample["segments"][profile]
            start, count = segment["startFrame"], segment["frameCount"]
            if (
                fps <= 0 or start < 0 or count < 1 or start + count > sample["sourceFrameCount"]
                or abs(segment["durationSeconds"] - float(count / fps)) > 1e-9
                or not re.fullmatch(r"[0-9a-f]{64}", segment["sha256"])
                or len(set(segment["sha256"])) == 1
            ):
                raise ValueError(f"{sample['id']}: invalid {profile} segment")
    if seen != set(PUBLIC_DOMAIN_SOURCES) | {"big-buck-bunny"}:
        raise ValueError("Corpus manifest membership is incomplete")
    return manifest


def y4m_header(stream):
    header = stream.readline(1024)
    tokens = header.split()
    if not tokens or tokens[0] != b"YUV4MPEG2" or not header.endswith(b"\n"):
        raise ValueError("Invalid YUV4MPEG2 stream header")
    properties = {token[:1]: token[1:].decode("ascii") for token in tokens[1:]}
    width, height = int(properties[b"W"]), int(properties[b"H"])
    if width < 1 or height < 1:
        raise ValueError("Invalid Y4M frame dimensions")
    pixel_format, depth = FORMATS[properties.get(b"C", "420jpeg")]
    frame_bytes = (width * height + 2 * ((width + 1) // 2) * ((height + 1) // 2))
    rate = properties[b"F"]
    shape = {
        "width": width,
        "height": height,
        "frameRate": None if rate == "0:0" else Fraction(rate.replace(":", "/")),
        "pixelFormat": pixel_format,
        "bitDepth": depth,
        "chromaLocation": properties.get(b"C", "unspecified"),
        "interlace": properties.get(b"I", "?"),
    }
    return header, shape, frame_bytes * (1 if depth == 8 else 2)


def read_frame(stream, frame_bytes):
    marker = stream.readline(1024)
    if not marker.endswith(b"\n") or marker.split()[:1] != [b"FRAME"]:
        raise ValueError("Missing Y4M frame marker")
    payload = stream.read(frame_bytes)
    if len(payload) != frame_bytes:
        raise ValueError("Truncated Y4M frame")
    return marker, payload


def check_shape(shape, sample, check_rate=True):
    expected = {key: sample[key] for key in ("width", "height", "pixelFormat", "bitDepth", "chromaLocation")}
    expected["interlace"] = "p"
    if check_rate:
        expected["frameRate"] = Fraction(sample["frameRate"])
    if any(shape[key] != value for key, value in expected.items()):
        raise ValueError(f"{sample['id']}: incorrect Y4M shape: {shape}")


def validate_frames(path, sample, count, check_rate=True):
    with path.open("rb") as stream:
        _, shape, frame_bytes = y4m_header(stream)
        check_shape(shape, sample, check_rate)
        for _ in range(count):
            read_frame(stream, frame_bytes)
        if stream.read(1):
            raise ValueError(f"{sample['id']}: unexpected bytes after {count} frames")


def capture(sample, segment, out):
    check_provenance(sample)
    start, count = segment["startFrame"], segment["frameCount"]
    url = sample["sourceUri"]
    compressed = url.endswith(".xz")
    if compressed:
        limit = 128 * 1024 * 1024
    else:
        limit = 1024 + (sample["width"] * sample["height"] * 3 // 2 + 1024) * (start + count)
    with tempfile.TemporaryDirectory(prefix="codec-lab-download-") as temp:
        prefix = Path(temp) / "source"
        result = subprocess.run([
            "curl", "-q", "--proto", "=https", "--silent", "--show-error", "--fail",
            "--connect-timeout", "20", "--max-time", "360", "--max-filesize", str(limit),
            "--range", f"0-{limit - 1}", "--output", str(prefix),
            "--write-out", "%{http_code} %{header_json}", url,
        ], capture_output=True, text=True)
        if result.returncode:
            raise ValueError(f"{sample['id']}: curl failed: {result.stderr.strip()}")
        status, raw_headers = result.stdout.split(" ", 1)
        headers = json.loads(raw_headers)
        if status != "206" or not headers.get("content-range", [""])[0].startswith("bytes 0-"):
            raise ValueError(f"{sample['id']}: server returned the wrong byte range")
        source = lzma.open(prefix) if compressed else prefix.open("rb")
        with source as stream:
            header, shape, frame_bytes = y4m_header(stream)
            check_shape(shape, sample)
            out.write(header)
            for frame in range(start + count):
                marker, payload = read_frame(stream, frame_bytes)
                if frame >= start:
                    out.write(marker)
                    out.write(payload)


def ensure_sample(cache, sample, profile, download=False):
    check_provenance(sample)
    segment = sample["segments"][profile]
    cache = cache / profile
    path = cache / f"{sample['id']}-{segment['sha256']}.y4m"
    if path.exists():
        if sha256(path) != segment["sha256"]:
            raise ValueError(f"{path.name}: SHA-256 mismatch")
        return path
    if not download:
        raise FileNotFoundError(f"{path.name}: missing; run corpus.py fetch --profile {profile}")
    cache.mkdir(parents=True, exist_ok=True)
    file = tempfile.NamedTemporaryFile(dir=cache, prefix=".sample-", delete=False)
    temporary = Path(file.name)
    try:
        with file:
            capture(sample, segment, file)
        if sha256(temporary) != segment["sha256"]:
            raise ValueError(f"{sample['id']}: downloaded segment SHA-256 mismatch")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


def select_samples(manifest, ids):
    available = {sample["id"]: sample for sample in manifest["samples"]}
    if not ids:
        return list(available.values())
    if len(ids) != len(set(ids)) or any(sample_id not in available for sample_id in ids):
        raise ValueError("Provide distinct sample IDs from corpus.json")
    return [available[sample_id] for sample_id in ids]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("fetch", "verify"))
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    parser.add_argument("--profile", choices=("baseline", "smoke"), default="baseline")
    parser.add_argument("--sample", action="append", help="Repeat to select multiple sample IDs")
    args = parser.parse_args()
    try:
        for sample in select_samples(load_manifest(), args.sample):
            path = ensure_sample(args.cache, sample, args.profile, download=args.action == "fetch")
            validate_frames(path, sample, sample["segments"][args.profile]["frameCount"])
            print(f"{sample['id']} {path.stat().st_size} bytes SHA-256 {sample['segments'][args.profile]['sha256']}")
    except (OSError, ValueError, KeyError, lzma.LZMAError) as error:
        parser.exit(1, f"Corpus verification failed: {error}\n")


if __name__ == "__main__":
    main()
