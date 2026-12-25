import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useLibraryWall } from "../hooks/useLibraryWall";
import { fetchLibraryWall } from "../lib/api";
import type { LibraryWallPayload } from "../lib/types";

vi.mock("../lib/api", () => ({ fetchLibraryWall: vi.fn() }));

const fetchMock = vi.mocked(fetchLibraryWall);
const wall = (generatedAt: string) => ({ generatedAt, films: [], series: [] }) as unknown as LibraryWallPayload;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("useLibraryWall", () => {
  it("loads the wall", async () => {
    const first = wall("a");
    fetchMock.mockResolvedValue(first);
    const { result } = renderHook(() => useLibraryWall());
    expect(result.current.isLoading).toBe(true);
    await act(async () => {});
    expect(result.current.data).toBe(first);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it("keeps the last good wall when a poll fails", async () => {
    vi.useFakeTimers();
    const first = wall("a");
    fetchMock.mockResolvedValueOnce(first).mockRejectedValue(new Error("De wand kon niet worden opgemeten"));
    const { result } = renderHook(() => useLibraryWall());
    await act(async () => {});
    expect(result.current.data).toBe(first);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe(first);
    expect(result.current.error).toBe("De wand kon niet worden opgemeten");
  });

  it("retry fetches again", async () => {
    fetchMock.mockRejectedValueOnce(new Error("stuk")).mockResolvedValue(wall("b"));
    const { result } = renderHook(() => useLibraryWall());
    await act(async () => {});
    expect(result.current.error).toBe("stuk");
    expect(result.current.data).toBeNull();
    await act(async () => {
      result.current.retry();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.generatedAt).toBe("b");
    expect(result.current.error).toBeNull();
  });

  it("aborts on unmount", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((s) => {
      signal = s;
      return new Promise(() => {});
    });
    const { unmount } = renderHook(() => useLibraryWall());
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});
