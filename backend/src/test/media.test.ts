import { describe, expect, it } from "vitest";

import { normalizeCodec, toCodecStatus } from "../domain/media";

describe("normalizeCodec", () => {
  it("normalizes av1 variants to av1", () => {
    expect(normalizeCodec("AV1")).toBe("av1");
    expect(normalizeCodec("AOMedia Video 1")).toBe("av1");
    expect(normalizeCodec("av01")).toBe("av1");
  });

  it("maps h264 and h265 variants", () => {
    expect(normalizeCodec("h264")).toBe("h264");
    expect(normalizeCodec("h.264")).toBe("h264");
    expect(normalizeCodec("x264")).toBe("h264");
    expect(normalizeCodec("avc")).toBe("h264");
    expect(normalizeCodec("avc1")).toBe("h264");
    expect(normalizeCodec("h265")).toBe("h265");
    expect(normalizeCodec("h.265")).toBe("h265");
    expect(normalizeCodec("x265")).toBe("h265");
    expect(normalizeCodec("hevc")).toBe("h265");
  });

  it("handles wrapper text that still contains a codec token", () => {
    expect(normalizeCodec("Video codec: H.264 / AVC1")).toBe("h264");
    expect(normalizeCodec("Encoded with HEVC (H.265)")).toBe("h265");
  });

  it("separates legacy video codecs from missing or unrecognized codecs", () => {
    expect(normalizeCodec(undefined)).toBe("unknown");
    expect(normalizeCodec(null)).toBe("unknown");
    expect(normalizeCodec("vp9")).toBe("other");
    expect(normalizeCodec("mpeg2video")).toBe("other");
    expect(normalizeCodec("vc1")).toBe("other");
    expect(normalizeCodec("totally-new-codec")).toBe("unknown");
  });
});

describe("toCodecStatus", () => {
  it("returns av1 for av1 and unknown for unknown", () => {
    expect(toCodecStatus("av1")).toBe("av1");
    expect(toCodecStatus("unknown")).toBe("unknown");
  });

  it("returns non-av1 for known non-av1 codecs", () => {
    expect(toCodecStatus("h264")).toBe("non-av1");
    expect(toCodecStatus("h265")).toBe("non-av1");
    expect(toCodecStatus("other")).toBe("non-av1");
  });
});
