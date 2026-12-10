import { useCallback, useEffect, useRef, useState } from "react";
import { useVisiblePolling } from "../hooks/useVisiblePolling";
import { apiFetch, readApiJson } from "../lib/auth";
import { formatBytes, formatCodec } from "../lib/formatters";
import { SectionHeader } from "./ui";
import "./ProcessingCandidatePreview.css";

type CandidatePreview = {
  checkedAt: string;
  totalEligible: number;
  excludedUncertain: number;
  items: Array<{ mediaId: number; title: string; secondaryTitle?: string | null; codec: string; sourceTier: string; sizeBytes: number | null; rank: number; reason: string }>;
};

export function ProcessingCandidatePreview() {
  const [data, setData] = useState<CandidatePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  /** A background tick failed while earlier candidates are still on screen: they stay, marked as outdated. */
  const [stale, setStale] = useState(false);
  const currentRequest = useRef<AbortController | null>(null);
  const hasData = useRef(false);
  // An explicit "Vernieuwen" shows the busy state and, on failure, removes the candidates (the preview must not pass
  // for current after the operator asked for a fresh one). A background tick is silent: it does not toggle
  // aria-busy, does not cancel a running request and keeps the last candidates with a short note when it fails.
  const load = useCallback(async (mode: "user" | "background" = "user"): Promise<boolean> => {
    const background = mode === "background";
    if (background && currentRequest.current) return true;
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    if (!background || !hasData.current) setLoading(true);
    try {
      const response = await apiFetch("/api/operations/tdarr/automation/candidates", { signal: controller.signal });
      if (!response.ok) throw new Error("Kandidaten niet beschikbaar");
      const next = await readApiJson<CandidatePreview>(response, "Kandidaten niet beschikbaar");
      if (!Array.isArray(next.items) || !Number.isFinite(next.totalEligible) || !Number.isFinite(next.excludedUncertain)
        || !Number.isFinite(Date.parse(next.checkedAt))) throw new Error("Kandidatenantwoord is onvolledig");
      if (!controller.signal.aborted) { hasData.current = true; setData(next); setError(false); setStale(false); }
      return true;
    } catch {
      if (controller.signal.aborted) return true;
      if (background && hasData.current) setStale(true);
      else { hasData.current = false; setData(null); setError(true); setStale(false); }
      return false;
    } finally {
      if (currentRequest.current === controller) currentRequest.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); return () => { currentRequest.current?.abort(); currentRequest.current = null; }; }, [load]);
  // A failed tick rethrows to the poll, so an unreachable backend is asked less often (up to every two minutes).
  const poll = useCallback(async () => { if (!(await load("background"))) throw new Error("Kandidaten niet beschikbaar"); }, [load]);
  useVisiblePolling(poll, { enabled: true, intervalMs: 60000, maxIntervalMs: 120000 });

  return <section className="processing-candidate-preview" aria-labelledby="candidate-preview-title" aria-busy={loading}>
    <SectionHeader
      actions={<button className="button-secondary" type="button" disabled={loading} onClick={() => { void load("user"); }}>{loading ? "Vernieuwen…" : "Vernieuwen"}</button>}
      description="Dit is de selectie vóór de Tdarr-voorcontrole."
      explanation={<>
        <p>Dezelfde rangorde als de automatische selectie: codecprioriteit, bronklasse en verwachte ruimtewinst.</p>
        <p>Beschikbare slots, collectiebezetting, opslag en de laatste broncontrole bepalen welk bestand werkelijk start.</p>
      </>}
      id="candidate-preview-title"
      title="Volgende kandidaten"
    />
    {error ? <p role="alert">Actuele kandidaten konden niet worden geladen. Probeer opnieuw zodra de kwaliteitswerkvoorraad beschikbaar is.</p>
      : !data ? <p role="status">Kandidaten laden…</p>
        : <>
          {stale ? <p className="candidate-preview-stale" role="status">Verouderd: de kandidaten konden niet worden vernieuwd. Hieronder staat de laatst gecontroleerde stand.</p> : null}
          <p className="candidate-preview-context">{data.totalEligible.toLocaleString("nl-BE")} nu selecteerbaar{data.excludedUncertain > 0 ? ` · ${data.excludedUncertain.toLocaleString("nl-BE")} tijdelijk uitgesloten door een onzekere overdracht` : ""}</p>
          {data.items.length === 0 ? <p>Er staan nu geen actuele kandidaten klaar voor de automatische voorcontrole.</p> : <ol>
            {data.items.map(item => <li key={item.mediaId}>
              <span className="candidate-preview-rank" aria-label={`Rang ${item.rank}`}>{item.rank}</span>
              <div><strong>{item.title}{item.secondaryTitle ? ` · ${item.secondaryTitle}` : ""}</strong><span>{formatCodec(item.codec)} · {item.sourceTier} · {item.sizeBytes == null ? "Omvang onbekend" : formatBytes(item.sizeBytes)}</span>
                <details><summary>Waarom deze prioriteit?</summary><p>{item.reason}</p></details></div>
            </li>)}
          </ol>}
          <p className="candidate-preview-context">Gecontroleerd om {new Date(data.checkedAt).toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" })}. De preview plant geen taken in.</p>
        </>}
  </section>;
}
