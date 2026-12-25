import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { sourceProblemCount, useSourceProblemCount, useSourceProblems } from "../hooks/useSourceProblems";
import { apiFetch } from "../lib/auth";

vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

it("is undefined while loading, then the number of files that need a new source", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response({ items: [{ queueItemId: 1 }, { queueItemId: 2 }] }));
  const { result } = renderHook(() => useSourceProblemCount(true));
  expect(result.current).toBeUndefined();
  await waitFor(() => expect(result.current).toBe(2));
  expect(vi.mocked(apiFetch)).toHaveBeenCalledWith("/api/operations/tdarr/source-problems");
});

it("keeps the last list through a failed refresh, and the count is null when it never loaded", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(response({ items: [{ queueItemId: 1 }] }));
  const { result } = renderHook(() => useSourceProblems(true));
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  vi.mocked(apiFetch).mockResolvedValueOnce(response({}, 503));
  await act(async () => { await result.current.reload(); });
  expect(result.current.items).toHaveLength(1);
  expect(result.current.failed).toBe(true);

  vi.mocked(apiFetch).mockResolvedValue(response({}, 503));
  const never = renderHook(() => useSourceProblemCount(true));
  await waitFor(() => expect(never.result.current).toBeNull());
});

it("forgets the count when it is switched off, and does not ask while off", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response({ items: [{ queueItemId: 1 }] }));
  const { result, rerender } = renderHook(({ enabled }) => useSourceProblemCount(enabled), { initialProps: { enabled: true } });
  await waitFor(() => expect(result.current).toBe(1));
  rerender({ enabled: false });
  expect(result.current).toBeUndefined();
  const calls = vi.mocked(apiFetch).mock.calls.length;
  renderHook(() => useSourceProblemCount(false));
  expect(vi.mocked(apiFetch).mock.calls.length).toBe(calls);
});

it("source problem count is unknown after a failed read", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(response({ items: [{ queueItemId: 1 }, { queueItemId: 2 }, { queueItemId: 3 }] }));
  const { result } = renderHook(() => useSourceProblems(true));
  await waitFor(() => expect(sourceProblemCount(result.current)).toBe(3));
  vi.mocked(apiFetch).mockResolvedValueOnce(response({}, 503));
  await act(async () => { await result.current.reload(); });
  // The old list may stay on screen under Problemen, but its number is no longer confirmed.
  expect(result.current.items).toHaveLength(3);
  expect(sourceProblemCount(result.current)).toBeNull();
});

it("never lets an older answer overwrite a newer one", async () => {
  let answerOld!: (value: Response) => void;
  vi.mocked(apiFetch).mockResolvedValueOnce(response({ items: [] }));
  const { result } = renderHook(() => useSourceProblems(true));
  await waitFor(() => expect(result.current.items).toEqual([]));
  vi.mocked(apiFetch)
    .mockImplementationOnce(() => new Promise<Response>(resolve => { answerOld = resolve; }))
    .mockResolvedValueOnce(response({ items: [{ queueItemId: 7 }] }));
  let older!: Promise<boolean>;
  await act(async () => { older = result.current.reload(); await result.current.reload(); });
  expect(result.current.items).toEqual([{ queueItemId: 7 }]);
  await act(async () => { answerOld(response({ items: [{ queueItemId: 1 }, { queueItemId: 2 }] })); await older; });
  expect(result.current.items).toEqual([{ queueItemId: 7 }]);
});
