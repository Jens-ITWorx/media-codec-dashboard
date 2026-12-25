import { useCallback, useEffect, useRef, useState } from "react";
import { useVisiblePolling } from "../hooks/useVisiblePolling";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { formatScore } from "../lib/formatters";

type RetryState = {
  settings: { enabled: boolean; maxAttempts: number };
  paused: boolean;
  attempts: Array<{ external_run_id: string; source_path: string; attempt: number; metric: string | null;
    cq: number | null; score: number | null; output_percent: number | null; next_cq: number | null; status: string; reason: string }>;
};
const labels: Record<string, string> = { pending: "Wacht op veilige toelating", dispatching: "Wordt aangeboden", submitted: "Nieuwe poging aangeboden",
  indeterminate: "Overdracht controleren", finished: "Poging afgerond", review: "Controle nodig", retained: "Origineel behouden", superseded: "Bron gewijzigd" };

export function QualityRetries() {
  const [state, setState] = useState<RetryState | null>(null);
  const [draft, setDraft] = useState<RetryState["settings"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // One read at a time; polling pauses in a hidden tab and backs off while the read keeps failing.
  const controllerRef = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await apiFetch("/api/operations/tdarr/quality-retries", { signal: controller.signal });
      if (!response.ok) throw new Error(await readApiError(response, "Kwaliteitspogingen konden niet worden geladen"));
      const next = await readApiJson<RetryState>(response, "Kwaliteitspogingen konden niet worden geladen");
      if (!controller.signal.aborted) { setState(next); setError(null); }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "Kwaliteitspogingen niet beschikbaar");
      throw cause;
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, []);
  useEffect(() => {
    void refresh().catch(() => undefined);
    return () => { controllerRef.current?.abort(); controllerRef.current = null; };
  }, [refresh]);
  useVisiblePolling(refresh, { enabled: true, intervalMs: 15_000, maxIntervalMs: 60_000 });
  const settings = draft ?? state?.settings;
  const save = async () => {
    if (!settings) return;
    setSaving(true); setSaveError(null); setSaved(false);
    try {
      const response = await apiFetch("/api/operations/tdarr/quality-retries", {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(settings),
      });
      if (!response.ok) throw new Error(await readApiError(response, "Opslaan is mislukt"));
      const updated = await readApiJson<RetryState["settings"]>(response, "Opslaan is mislukt");
      setState(previous => previous ? { ...previous, settings: updated } : previous); setDraft(null); setSaved(true);
    } catch (cause) { setSaveError(cause instanceof Error ? cause.message : "Opslaan is mislukt"); }
    finally { setSaving(false); }
  };
  return <details className="ins-fold ins-retries">
    <summary><span><strong>Automatisch kwaliteit verbeteren</strong><small>VMAF 95 · HDR XPSNR 41 · alleen met ruimtebesparing</small></span>
      <b>{state ? state.paused ? "Gepauzeerd" : state.settings.enabled ? "Ingeschakeld" : "Uitgeschakeld" : "Laden…"}</b></summary>
    <div className="ins-retries__body">
      <p>Een kleine scoretekortkoming krijgt een nieuwe poging vanaf het origineel, met één of twee CQ-punten minder. Elke output wordt opnieuw gecontroleerd. Grote afwijkingen, ontbrekende verbetering en technische fouten stoppen voor controle.</p>
      {state?.paused && <p role="status">Automatische verwerking staat stil. Er worden geen nieuwe kwaliteitspogingen aangeboden.</p>}
      {settings && <div className="ins-retries__settings">
        <label><input type="checkbox" checked={settings.enabled} onChange={event => { setDraft({ ...settings, enabled: event.target.checked }); setSaved(false); }} /> Kwaliteit automatisch opnieuw proberen</label>
        <label>Maximale volledige pogingen, inclusief de eerste <input type="number" min={2} max={6} value={settings.maxAttempts}
          onChange={event => { setDraft({ ...settings, maxAttempts: Number(event.target.value) }); setSaved(false); }} /></label>
        <button type="button" disabled={saving || settings.maxAttempts < 2 || settings.maxAttempts > 6 || !Number.isInteger(settings.maxAttempts)} onClick={() => void save()}>{saving ? "Opslaan…" : "Instellingen opslaan"}</button>
      </div>}
      {error && <p role="alert">{error}</p>}{saveError && <p role="alert">{saveError}</p>}{saved && <p role="status">Opgeslagen. De algemene verwerkingspauze blijft gelden.</p>}
      {state?.attempts.length === 0 && <p>Nog geen pogingen geregistreerd met deze regeling. Oude foutmeldingen worden niet automatisch opnieuw aangeboden.</p>}
      <ol className="ins-retries__attempts">{state?.attempts.map(attempt => <li key={attempt.external_run_id}>
        <strong>{attempt.source_path.split(/[\\/]/).at(-1)}</strong>
        <span>Poging {attempt.attempt}{attempt.cq !== null ? ` · CQ ${attempt.cq}` : ""}
          {attempt.score !== null ? ` · ${attempt.metric?.toUpperCase()} ${formatScore(attempt.score, 3)}` : " · Geen definitieve kwaliteitsmeting"}
          {attempt.output_percent !== null ? ` · ${formatScore(100 - attempt.output_percent, 1)}% besparing` : ""}</span>
        <span>{labels[attempt.status] ?? attempt.status}{attempt.next_cq !== null ? ` · volgende CQ ${attempt.next_cq}` : ""}</span>
        <p>{attempt.reason}</p>
      </li>)}</ol>
    </div>
  </details>;
}
