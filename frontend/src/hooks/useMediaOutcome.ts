import { useEffect, useState } from "react";

import { apiFetch, readApiJson } from "../lib/auth";

export type MediaOutcome = {
  sourceBytes: number | null;
  outputBytes: number | null;
  /** The saving of the current conversion in whole percent, only when both sizes are known and it shrank. */
  savingPercent: number | null;
  metric: string | null;
  score: number | null;
  passed: boolean | null;
  streamsPassed: boolean | null;
};

type Evidence = {
  attempts: Array<{
    current: boolean; state: string; terminalOutcome: string | null; sourceSizeBytes: number | null; outputSizeBytes: number | null;
    comparisons: Array<{ metric: string; meanScore: number; passed: boolean }>;
    validation: Record<string, number> | null;
  }>;
};

const cache = new Map<number, MediaOutcome | null>();

/**
 * The outcome of the current conversion of one file, read from its bewijsdossier (read-only): the source and output
 * size, the measured quality score and whether the stream check passed. Null while it loads, when it fails, or when
 * the file has no completed current conversion: then the detail shows nothing it cannot prove.
 */
export function useMediaOutcome(mediaId: number | null | undefined): MediaOutcome | null {
  const [outcome, setOutcome] = useState<MediaOutcome | null>(() => (mediaId != null ? cache.get(mediaId) ?? null : null));
  useEffect(() => {
    if (mediaId == null) { setOutcome(null); return undefined; }
    if (cache.has(mediaId)) { setOutcome(cache.get(mediaId) ?? null); return undefined; }
    setOutcome(null);
    const controller = new AbortController();
    void Promise.resolve()
      .then(() => apiFetch(`/api/platform/ledger/${mediaId}/evidence?offset=0`, { signal: controller.signal }))
      .then((response) => response)
      .then((response) => (response?.ok ? readApiJson<Evidence>(response, "Meetbewijs kon niet worden gelezen") : null))
      .then((data) => {
        const run = data?.attempts.find((attempt) => attempt.current && attempt.state === "completed" && attempt.terminalOutcome !== "retained");
        if (!run) { cache.set(mediaId, null); setOutcome(null); return; }
        const comparison = run.comparisons[0] ?? null;
        const saving = run.sourceSizeBytes && run.outputSizeBytes && run.outputSizeBytes < run.sourceSizeBytes
          ? Math.round((1 - run.outputSizeBytes / run.sourceSizeBytes) * 100) : null;
        const value: MediaOutcome = {
          sourceBytes: run.sourceSizeBytes, outputBytes: run.outputSizeBytes, savingPercent: saving,
          metric: comparison?.metric ?? null, score: comparison?.meanScore ?? null, passed: comparison?.passed ?? null,
          streamsPassed: run.validation ? Object.values(run.validation).every((entry) => entry === 1) : null,
        };
        cache.set(mediaId, value);
        setOutcome(value);
      })
      .catch(() => { if (!controller.signal.aborted) setOutcome(null); });
    return () => controller.abort();
  }, [mediaId]);
  return outcome;
}
