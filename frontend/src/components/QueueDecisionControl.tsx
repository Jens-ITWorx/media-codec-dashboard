import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { conversionEligibilityReason } from "../lib/conversionEligibilityLabels";

type Disposition = "planned" | "deferred" | "ignored";
type ConversionEligibility = { eligible: boolean; reason: string; state: string };

const DISPOSITION_LABELS: Record<Disposition, string> = { planned: "Inplannen", deferred: "Uitstellen", ignored: "Uitsluiten" };

/** `onSaved` asks the library, the priorities and the signal to read again once a decision is stored. */
export function QueueDecisionControl({ mediaId, onSaved }: { mediaId: number; onSaved?: () => void }) {
  const [value, setValue] = useState<Disposition | null>(null);
  const [saving, setSaving] = useState(false);
  const [conversionIntegration, setConversionIntegration] = useState<"tdarr" | "webhook" | "none">("none");
  const [conversionEligibility, setConversionEligibility] = useState<ConversionEligibility | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loadedMediaId, setLoadedMediaId] = useState<number | null>(null);
  const loadVersionRef = useRef(0);
  const activeMediaIdRef = useRef(mediaId);

  useLayoutEffect(() => { activeMediaIdRef.current = mediaId; }, [mediaId]);

  useEffect(() => {
    const controller = new AbortController();
    const loadVersion = ++loadVersionRef.current;
    setLoadedMediaId(null);
    setValue(null);
    setConversionEligibility(null);
    setConversionIntegration("none");
    setMessage(null);
    setSaving(false);
    void apiFetch(`/api/operations/decisions/${mediaId}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("De lokale beslissing is niet beschikbaar.");
        return readApiJson<{
          decision?: { disposition: Disposition } | null;
          conversionIntegration?: "tdarr" | "webhook" | "none";
          conversionEligibility?: ConversionEligibility;
        }>(response, "De lokale beslissing kon niet worden geladen");
      })
      .then((payload) => {
        if (!controller.signal.aborted && loadVersion === loadVersionRef.current) {
          setValue(payload.decision?.disposition ?? null);
          setConversionEligibility(payload.conversionEligibility ?? null);
          setConversionIntegration(payload.conversionIntegration ?? "none");
          setLoadedMediaId(mediaId);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && loadVersion === loadVersionRef.current) setMessage("De lokale beslissing is niet beschikbaar.");
      });
    return () => controller.abort();
  }, [mediaId]);

  async function choose(next: Disposition | null) {
    const requestMediaId = mediaId;
    setSaving(true);
    setMessage(null);
    try {
      const response = await apiFetch(`/api/operations/decisions/${mediaId}`, {
        method: next ? "PUT" : "DELETE",
        headers: next ? { "content-type": "application/json" } : undefined,
        body: next ? JSON.stringify({ disposition: next }) : undefined,
      });
      if (!response.ok) {
        throw new Error(await readApiError(response, "De lokale beslissing kon niet worden opgeslagen"));
      }
      if (activeMediaIdRef.current === requestMediaId) setValue(next);
      onSaved?.();
    } catch (error) {
      if (activeMediaIdRef.current === requestMediaId) setMessage(error instanceof Error ? error.message : "De lokale beslissing kon niet worden opgeslagen.");
    } finally {
      if (activeMediaIdRef.current === requestMediaId) setSaving(false);
    }
  }

  return (
    <div className="queue-decision" aria-label="Lokale wachtrijbeslissing">
      <div><p className="detail-readiness__label">Eigen beslissing</p><p>Inplannen gaat nooit boven bronbewijs; de bronbibliotheken blijven alleen-lezen.</p></div>
      <div className="queue-decision__actions">
        {(["planned", "deferred", "ignored"] as Disposition[]).map((disposition) => <button aria-pressed={value === disposition} className={value === disposition ? "is-active" : ""} disabled={saving || loadedMediaId !== mediaId} key={disposition} onClick={() => void choose(disposition)} type="button">{DISPOSITION_LABELS[disposition]}</button>)}
        {value ? <button disabled={saving || loadedMediaId !== mediaId} onClick={() => void choose(null)} type="button">Wissen</button> : null}
      </div>
      {conversionEligibility ? <p className={`queue-eligibility queue-eligibility--${conversionEligibility.eligible ? "ready" : "blocked"}`}><strong>{conversionEligibility.eligible ? "Klaar voor verwerking" : "Verwerking geblokkeerd"}</strong><span>{conversionEligibilityReason(conversionEligibility)}</span></p> : null}
      {conversionEligibility?.eligible && conversionIntegration === "tdarr" ? <a className="queue-decision__processing-link" href="/processing">Open in Verwerking <span aria-hidden="true">→</span></a> : null}
      {message ? <p aria-live="polite" role="status">{message}</p> : null}
    </div>
  );
}
