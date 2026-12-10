import { describe, expect, it } from "vitest";

import { mapMediaPath, normalizeMediaPath, pathIsInside } from "../domain/pathMappings";

describe("media path mappings", () => {
  it("normalizes Windows, UNC and trailing separators consistently", () => {
    expect(normalizeMediaPath("  \\\\NAS\\media\\Films\\Movie\\ ")).toBe("/NAS/media/Films/Movie");
  });

  it("uses the longest matching prefix without matching sibling directories", () => {
    const mappings = [
      { from: "/Films", to: "/mnt/media/Films" },
      { from: "/Films/Special", to: "/mnt/archive/Special" },
    ];
    expect(mapMediaPath("/Films/Special/title.mkv", mappings)).toBe("/mnt/archive/Special/title.mkv");
    expect(mapMediaPath("/Films/title.mkv", mappings)).toBe("/mnt/media/Films/title.mkv");
    expect(mapMediaPath("/Films-old/title.mkv", mappings)).toBeNull();
  });

  it("matches a file only to its containing library", () => {
    expect(pathIsInside("/mnt/media/Films/title.mkv", "/mnt/media/Films")).toBe(true);
    expect(pathIsInside("/mnt/media/Films-old/title.mkv", "/mnt/media/Films")).toBe(false);
  });

  it("rejects traversal-like source and mapping paths", () => {
    expect(mapMediaPath("/Series/../private/file.mkv", [{ from: "/Series", to: "/mnt/media/Series" }])).toBeNull();
    expect(mapMediaPath("/Series/show/file.mkv", [{ from: "/Series", to: "/mnt/media/../private" }])).toBeNull();
    expect(pathIsInside("/mnt/media/Series/../../private", "/mnt/media/Series")).toBe(false);
  });
});
