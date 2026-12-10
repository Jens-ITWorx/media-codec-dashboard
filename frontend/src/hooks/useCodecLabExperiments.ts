import { useEffect, useState } from "react";
import { fetchCodecLabExperiments } from "../lib/api";
import type { CodecLabExperiment } from "../lib/codecLab";

export function useCodecLabExperiments(enabled: boolean) {
  const [data, setData] = useState<CodecLabExperiment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(true);
  const [nextOffset, setNextOffset] = useState<number>();
  const [request, setRequest] = useState({ offset: 0 });

  useEffect(() => {
    if (!enabled) {
      if (request.offset !== 0) setRequest({ offset: 0 });
      return;
    }
    const controller = new AbortController();
    setPending(true);
    setError(null);
    void fetchCodecLabExperiments(request.offset, controller.signal).then((result) => {
      if (!controller.signal.aborted) {
        setData((current) => {
          const items = current?.slice(0, request.offset) ?? [];
          // An import before this page shifts subsequent offsets; keep one card per experiment.
          const seen = new Set(items.map((item) => item.experimentId));
          return [...items, ...result.experiments.filter((item) => !seen.has(item.experimentId))];
        });
        setNextOffset(result.nextOffset);
      }
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) {
        setError(caught instanceof Error ? caught.message : "Codec Lab-experimenten konden niet worden geladen");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setPending(false);
    });
    return () => controller.abort();
  }, [enabled, request]);

  return {
    data,
    error,
    loading: pending && data === null,
    refreshing: pending && data !== null,
    refresh: () => setRequest({ offset: 0 }),
    retry: () => setRequest({ offset: request.offset }),
    loadMore: nextOffset === undefined ? undefined : () => setRequest({ offset: nextOffset }),
  };
}
