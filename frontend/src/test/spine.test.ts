import { describe, expect, it } from "vitest";
import { chunkShelves, estimateShare, layoutShelf, remainingShare } from "../lib/spine";

const I = (...bytes: (number | null)[]) => bytes.map((value, index) => ({ key: `k${index}`, bytes: value }));
const widths = (layout: ReturnType<typeof layoutShelf>) => layout.spines.map((spine) => spine.width);

describe("layoutShelf", () => {
  it("uses one scale for the whole shelf", () => {
    expect(widths(layoutShelf(I(40, 20, 10), 700, { max: 1000 }))).toEqual([400, 200, 100]);
  });

  it("keeps a small file clickable at the minimum width next to a huge one", () => {
    const layout = layoutShelf(I(100, 1), 202);
    expect(layout.spines[1]).toEqual({ key: "k1", width: 24, size: "minimum" });
    expect(layout.spines[0]!.size).toBe("true");
  });

  it("keeps a 300 MB file at the minimum next to 100 GB", () => {
    const layout = layoutShelf(I(100e9, 300e6), 800);
    expect(layout.spines[1]).toMatchObject({ width: 24, size: "minimum" });
    expect(layout.spines[0]!.width).toBeCloseTo(140);
  });

  it("does not fill the shelf with only a few files", () => {
    expect(widths(layoutShelf(I(40, 20, 10), 2000))).toEqual([140, 70, 35]);
  });

  it("gives an unknown size a fixed width and never an invented thickness", () => {
    expect(layoutShelf(I(null, 10), 200).spines[0]).toEqual({ key: "k0", width: 36, size: "unknown" });
    expect(layoutShelf(I(0), 200).spines[0]!.size).toBe("unknown");
  });

  it("lets the shelf scroll when it is too narrow", () => {
    expect(layoutShelf(I(5, 5, 5), 30).used).toBe(72);
  });

  it("repeats the split so thin spines do not break the scale", () => {
    expect(layoutShelf(I(100, 30, 1), 150).used).toBeCloseTo(150);
  });

  it("reports the scale in pixels per byte", () => {
    expect(layoutShelf(I(40, 20, 10), 700, { max: 1000 }).pxPerByte).toBe(10);
  });
});

describe("remainingShare", () => {
  it("is the share of the source that is left", () => {
    expect(remainingShare(10, 4)).toBe(0.4);
  });
  it("gives no gain when the file grew", () => {
    expect(remainingShare(10, 12)).toBe(1);
  });
  it("stays unknown", () => {
    expect(remainingShare(10, null)).toBeNull();
    expect(remainingShare(null, 4)).toBeNull();
    expect(remainingShare(0, 4)).toBeNull();
  });
  it("treats an output of zero bytes as unknown, not as a total saving", () => {
    expect(remainingShare(10, 0)).toBeNull();
  });
});

describe("estimateShare", () => {
  const base = { phase: "Definitieve encode", progress: 50, sourceSizeBytes: 100, outputSizeBytes: 20 };
  it("extrapolates the half-written output during the final encode", () => {
    expect(estimateShare(base)).toBe(0.4);
  });
  it("waits until 5 percent", () => {
    expect(estimateShare({ ...base, progress: 4, outputSizeBytes: 2 })).toBeNull();
    expect(estimateShare({ ...base, progress: 5, outputSizeBytes: 2 })).toBe(0.4);
  });
  it("does not estimate in other phases", () => {
    expect(estimateShare({ ...base, phase: "Proefencodes en kwaliteitsvergelijking" })).toBeNull();
  });
  it("does not estimate with missing numbers", () => {
    expect(estimateShare({ ...base, progress: null })).toBeNull();
    expect(estimateShare({ ...base, outputSizeBytes: null })).toBeNull();
    expect(estimateShare({ ...base, sourceSizeBytes: null })).toBeNull();
  });
  it("does not estimate from an output of zero bytes", () => {
    expect(estimateShare({ ...base, outputSizeBytes: 0 })).toBeNull();
  });
  it("never goes above 1", () => {
    expect(estimateShare({ ...base, outputSizeBytes: 90 })).toBe(1);
  });
});

describe("chunkShelves", () => {
  it("splits at 44 px per spine by default", () => {
    expect(chunkShelves(Array(70).fill(0), 1360).map((shelf) => shelf.length)).toEqual([30, 30, 10]);
  });
  it("always puts at least one spine on a shelf", () => {
    expect(chunkShelves([1, 2], 10).map((shelf) => shelf.length)).toEqual([1, 1]);
  });
  it("takes a custom spine target", () => {
    expect(chunkShelves(Array(5).fill(0), 100, 50).map((shelf) => shelf.length)).toEqual([2, 2, 1]);
  });
  it("gives no shelves for no items", () => {
    expect(chunkShelves([], 1000)).toEqual([]);
  });
});
