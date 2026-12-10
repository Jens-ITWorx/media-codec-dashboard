import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { useVisiblePolling } from "./useVisiblePolling";

type Scan = {
  id: number; status: "running" | "paused" | "completed"; total: number; checked: number; issues: number;
  startedAt: string; updatedAt: string; completedAt: string | null; importedSince: string | null;
};

export type IntegrityIssue = {
  id: number; title: string; path: string; status: "suspect" | "unreadable" | "changed";
  reason: "zero-run" | "empty" | "size-mismatch" | "read-error" | "path-rejected" | "changed";
  expectedBytes: number | null; actualBytes: number | null; bytesRead: number; firstZeroOffset: number | null; longestZeroRun: number;
};

type Snapshot = {
  scan: Scan | null; items: IntegrityIssue[]; offset: number; limit: number;
  currentFile?: { title: string; path: string; expectedBytes: number | null; bytesRead: number } | null;
};
type Command = "start" | "pause" | "resume";

export function useLibraryIntegrity() {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"read" | Command | null>("read");
  const active = useRef<{ controller: AbortController; command?: Command } | null>(null);
  const retryOffset = useRef(0);

  const request = useCallback(async (offset: number, command?: Command, scope?: "recent") => {
    if (active.current?.command) return;
    active.current?.controller.abort();
    const controller = new AbortController();
    active.current = { controller, command };
    retryOffset.current = offset;
    setBusy(command ?? "read");
    setError("");
    try {
      const endpoint = command ? `/api/library-integrity/${command}${scope === "recent" ? "?scope=recent" : ""}` :
        `/api/library-integrity?offset=${offset}&limit=25`;
      const response = await apiFetch(endpoint, { method: command ? "POST" : "GET", signal: controller.signal });
      if (!response.ok) throw new Error(await readApiError(response, "Bestandscontrole niet beschikbaar"));
      const snapshot = await readApiJson<Snapshot | null>(response, "Bestandscontrole niet beschikbaar");
      if (!snapshot || !Array.isArray(snapshot.items) || !Number.isSafeInteger(snapshot.offset) || !(snapshot.limit > 0) ||
        !(snapshot.scan === null || ["running", "paused", "completed"].includes(snapshot.scan?.status))) {
        throw new Error("De bestandscontrole gaf een onvolledig antwoord.");
      }
      if (!controller.signal.aborted) setData(snapshot);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Bestandscontrole niet beschikbaar.");
    } finally {
      if (active.current?.controller === controller) {
        active.current = null;
        setBusy(null);
      }
    }
  }, []);

  useEffect(() => {
    void request(0);
    return () => { active.current?.controller.abort(); active.current = null; };
  }, [request]);
  useVisiblePolling(() => {
    if (!active.current) return request(data?.offset ?? 0);
  }, { enabled: data?.scan?.status === "running" && !error, intervalMs: 10_000 });
  return { data, error, busy, request, retry: () => request(retryOffset.current) };
}
