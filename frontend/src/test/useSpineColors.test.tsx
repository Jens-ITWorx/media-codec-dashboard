import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSpineColorsForTests, useSpineColors } from "../hooks/useSpineColors";
import { NEUTRAL_SPINE } from "../lib/spineColor";

const KEY = "media-fidelity:spine-colors";
const RED = [160, 20, 20];

let loads: Record<string, number>;
let active: number;
let maxParallelLoads: number;
let failing: Set<string>;
let hanging: Set<string>;

const loadsFor = (url: string) => loads[url] ?? 0;

class FakeImage {
  crossOrigin = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(url: string) {
    loads[url] = loadsFor(url) + 1;
    active += 1;
    maxParallelLoads = Math.max(maxParallelLoads, active);
    // A hung poster never answers.
    if (hanging.has(url)) return;
    setTimeout(() => {
      active -= 1;
      if (failing.has(url)) this.onerror?.();
      else this.onload?.();
    }, 5);
  }
}

beforeEach(() => {
  loads = {};
  active = 0;
  maxParallelLoads = 0;
  failing = new Set();
  hanging = new Set();
  window.localStorage.clear();
  resetSpineColorsForTests();
  vi.stubGlobal("Image", FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        drawImage: () => undefined,
        getImageData: () => ({ data: new Uint8ClampedArray(Array.from({ length: 16 * 24 }, () => [...RED, 255]).flat()) }),
      }) as unknown as CanvasRenderingContext2D,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useSpineColors", () => {
  it("gives the neutral spine for a missing poster", () => {
    const { result } = renderHook(() => useSpineColors([null, undefined]));
    expect(result.current(null)).toEqual(NEUTRAL_SPINE);
    expect(result.current(undefined)).toEqual(NEUTRAL_SPINE);
  });

  it("starts neutral, then takes the colour of the poster", async () => {
    const { result } = renderHook(() => useSpineColors(["https://poster/a.jpg"]));
    expect(result.current("https://poster/a.jpg")).toEqual(NEUTRAL_SPINE);
    await waitFor(() => expect(result.current("https://poster/a.jpg").background).toBe("#a01414"));
  });

  it("ignores corrupt storage and does not store a failed load", async () => {
    window.localStorage.setItem(KEY, "{kapot");
    failing.add("https://poster/a.jpg");
    const { result } = renderHook(() => useSpineColors(["https://poster/a.jpg"]));
    await waitFor(() => expect(loadsFor("https://poster/a.jpg")).toBe(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current("https://poster/a.jpg")).toEqual(NEUTRAL_SPINE);
    expect(window.localStorage.getItem(KEY)).toBe("{kapot");
  });

  it("loads at most 4 posters in parallel", async () => {
    const urls = Array.from({ length: 12 }, (_, index) => `https://poster/${index}.jpg`);
    const { result } = renderHook(() => useSpineColors(urls));
    await waitFor(() => expect(result.current(urls[11]).background).toBe("#a01414"));
    expect(maxParallelLoads).toBe(4);
    expect(urls.every((url) => loadsFor(url) === 1)).toBe(true);
  });

  it("reads a poster colour from storage the second time", async () => {
    const first = renderHook(() => useSpineColors(["https://poster/b.jpg"]));
    await waitFor(() => expect(first.result.current("https://poster/b.jpg").background).toBe("#a01414"));
    first.unmount();

    const second = renderHook(() => useSpineColors(["https://poster/b.jpg"]));
    expect(second.result.current("https://poster/b.jpg").background).toBe("#a01414");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(loadsFor("https://poster/b.jpg")).toBe(1);
  });

  it("stores up to 3000 spine colours (the whole wall: films and series) and drops the oldest", async () => {
    const stored = Array.from({ length: 3000 }, (_, index) => [`https://poster/old-${index}.jpg`, "#336699"]);
    window.localStorage.setItem(KEY, JSON.stringify(stored));
    const { result } = renderHook(() => useSpineColors(["https://poster/new.jpg"]));
    await waitFor(() => expect(result.current("https://poster/new.jpg").background).toBe("#a01414"));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).at(-1)[0]).toBe("https://poster/new.jpg"));
    const after = JSON.parse(window.localStorage.getItem(KEY)!) as [string, string][];
    expect(after).toHaveLength(3000);
    expect(after[0]![0]).toBe("https://poster/old-1.jpg");
    expect(after.at(-1)![0]).toBe("https://poster/new.jpg");
  });

  it("loads at most 4 posters at a time across all shelves together", async () => {
    const shelves = [0, 1, 2].map((shelf) => Array.from({ length: 8 }, (_, index) => `https://poster/s${shelf}-${index}.jpg`));
    const hooks = shelves.map((urls) => renderHook(() => useSpineColors(urls)));
    await waitFor(() => expect(shelves.every((urls, index) => urls.every((url) => hooks[index]!.result.current(url).background === "#a01414"))).toBe(true));
    expect(maxParallelLoads).toBe(4);
    expect(shelves.flat().every((url) => loadsFor(url) === 1)).toBe(true);
  });

  it("does not load a poster twice when two shelves want it", async () => {
    const first = renderHook(() => useSpineColors(["https://poster/shared.jpg"]));
    const second = renderHook(() => useSpineColors(["https://poster/shared.jpg"]));
    await waitFor(() => expect(second.result.current("https://poster/shared.jpg").background).toBe("#a01414"));
    expect(first.result.current("https://poster/shared.jpg").background).toBe("#a01414");
    expect(loadsFor("https://poster/shared.jpg")).toBe(1);
  });

  it("keeps the colours of every shelf in storage", async () => {
    const first = renderHook(() => useSpineColors(["https://poster/a.jpg", "https://poster/b.jpg"]));
    const second = renderHook(() => useSpineColors(["https://poster/c.jpg", "https://poster/d.jpg"]));
    await waitFor(() => expect(second.result.current("https://poster/d.jpg").background).toBe("#a01414"));
    await waitFor(() => expect(first.result.current("https://poster/b.jpg").background).toBe("#a01414"));
    await waitFor(() => {
      const stored = new Map(JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as [string, string][]);
      expect(["a", "b", "c", "d"].every((name) => stored.has(`https://poster/${name}.jpg`))).toBe(true);
    });
  });

  it("gives up on a hung poster after about 8 seconds, frees its place and does not store it", async () => {
    vi.useFakeTimers();
    const hung = Array.from({ length: 4 }, (_, index) => `https://poster/hung-${index}.jpg`);
    hung.forEach((url) => hanging.add(url));
    const next = "https://poster/next.jpg";
    const { result } = renderHook(() => useSpineColors([...hung, next]));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    // All four places are taken by posters that do not answer.
    expect(loadsFor(next)).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(loadsFor(next)).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(result.current(next).background).toBe("#a01414");
    expect(hung.every((url) => result.current(url).background === NEUTRAL_SPINE.background)).toBe(true);
    const stored = new Map(JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as [string, string][]);
    expect(stored.has(next)).toBe(true);
    expect(hung.some((url) => stored.has(url))).toBe(false);
  });

  it("tries a poster that timed out once more at the back of the queue (a slow artwork proxy under load)", async () => {
    vi.useFakeTimers();
    const slow = "https://poster/slow.jpg";
    hanging.add(slow);
    const { result } = renderHook(() => useSpineColors([slow]));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(loadsFor(slow)).toBe(1);
    // The proxy is quicker the second time: the retry answers and the spine takes the colour after all.
    hanging.delete(slow);
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(loadsFor(slow)).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(result.current(slow).background).toBe("#a01414");
    // A poster that hangs twice stays neutral for the rest of the session.
    const stuck = "https://poster/stuck.jpg";
    hanging.add(stuck);
    const second = renderHook(() => useSpineColors([stuck]));
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(loadsFor(stuck)).toBe(2);
    expect(second.result.current(stuck).background).toBe(NEUTRAL_SPINE.background);
  });

  it("drops the queued posters of a shelf that is no longer mounted", async () => {
    const urls = Array.from({ length: 12 }, (_, index) => `https://poster/gone-${index}.jpg`);
    const { unmount } = renderHook(() => useSpineColors(urls));
    unmount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    // The four that were already loading finish; the eight still waiting are never fetched.
    expect(urls.slice(0, 4).every((url) => loadsFor(url) === 1)).toBe(true);
    expect(urls.slice(4).every((url) => loadsFor(url) === 0)).toBe(true);
  });

  it("works when storage is full or blocked", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const { result } = renderHook(() => useSpineColors(["https://poster/a.jpg"]));
    await waitFor(() => expect(result.current("https://poster/a.jpg").background).toBe("#a01414"));
  });

  it("works when reading storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useSpineColors([]));
    expect(result.current("https://poster/a.jpg")).toEqual(NEUTRAL_SPINE);
  });
});
