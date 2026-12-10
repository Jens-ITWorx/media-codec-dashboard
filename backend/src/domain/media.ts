export type Codec = "av1" | "h264" | "h265" | "other" | "unknown";

export type CodecStatus = "av1" | "non-av1" | "unknown";

const av1Variants = new Set(["av1", "av01", "aomedia video 1"]);
const h264Variants = new Set(["h264", "x264", "avc", "avc1"]);
const h265Variants = new Set(["h265", "x265", "hevc"]);
const legacyVideoVariants = new Set([
  "divx",
  "mpeg1video",
  "mpeg2",
  "mpeg2video",
  "mpeg4",
  "msmpeg4",
  "theora",
  "vc1",
  "vp8",
  "vp9",
  "wmv3",
  "xvid",
]);

function compactCodecLabel(value: string): string {
  return value.replace(/[^a-z0-9]+/g, "");
}

export function normalizeCodec(input: string | null | undefined): Codec {
  const normalized = input?.trim().toLowerCase();

  if (!normalized) {
    return "unknown";
  }

  const compact = compactCodecLabel(normalized);

  if (av1Variants.has(normalized) || compact.includes("av01") || compact.includes("av1")) {
    return "av1";
  }

  if (h264Variants.has(normalized) || compact.includes("h264") || compact.includes("x264") || compact.includes("avc1") || compact.includes("avc")) {
    return "h264";
  }

  if (h265Variants.has(normalized) || compact.includes("h265") || compact.includes("x265") || compact.includes("hevc")) {
    return "h265";
  }

  if (legacyVideoVariants.has(normalized) || [...legacyVideoVariants].some((variant) => compact.includes(compactCodecLabel(variant)))) {
    return "other";
  }

  return "unknown";
}

export function toCodecStatus(codec: Codec): CodecStatus {
  if (codec === "av1") {
    return "av1";
  }

  if (codec === "unknown") {
    return "unknown";
  }

  return "non-av1";
}
