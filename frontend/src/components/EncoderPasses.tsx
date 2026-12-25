import { useCallback, useEffect, useRef, useState } from "react";
import { useVisiblePolling } from "../hooks/useVisiblePolling";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { formatScore } from "../lib/formatters";

type Settings = { enabled: boolean; maxGpuPercent: number; nightStartHour: number; nightEndHour: number };
type PassState = {
  settings: Settings;
  flowReady: boolean;
  inNightWindow: boolean;
  counts: Array<{ kind: "gpu-measure" | "svt-av1"; status: string; outcome: string; count: number }>;
  recent: Array<{ external_run_id: string; kind: "gpu-measure" | "svt-av1"; status: string; outcome: string | null; gpu_percent: number | null;
    source_size_bytes: number; output_size_bytes: number | null; updated_at: string; title: string | null; secondary_title: string | null }>;
};
const kindLabels = { "gpu-measure": "GPU-meting", "svt-av1": "SVT-AV1 (CPU)" } as const;
const outcomeLabels: Record<string, string> = { converted: "Omgezet", retained: "Origineel behouden", failed: "Mislukt", "no-result": "Geen resultaat binnen 48 uur" };
const statusLabels: Record<string, string> = { dispatching: "Wordt aangeboden", submitted: "Bezig", indeterminate: "Overdracht controleren" };
const total = (state: PassState, kind: PassState["counts"][number]["kind"], status?: string, outcome?: string) => state.counts
  .filter(row => row.kind === kind && (status === undefined || row.status === status) && (outcome === undefined || row.outcome === outcome))
  .reduce((sum, row) => sum + row.count, 0);

export function EncoderPasses() {
  const [state, setState] = useState<PassState | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // One read at a time; polling pauses in a hidden tab and backs off while the read keeps failing.
  const controllerRef = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await apiFetch("/api/operations/tdarr/encoder-passes", { signal: controller.signal });
      if (!response.ok) throw new Error(await readApiError(response, "Tweede passes konden niet worden geladen"));
      const next = await readApiJson<PassState>(response, "Tweede passes konden niet worden geladen");
      if (!controller.signal.aborted) { setState(next); setError(null); }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "Tweede passes niet beschikbaar");
      throw cause;
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, []);
  useEffect(() => {
    void refresh().catch(() => undefined);
    return () => { controllerRef.current?.abort(); controllerRef.current = null; };
  }, [refresh]);
  useVisiblePolling(refresh, { enabled: true, intervalMs: 30_000, maxIntervalMs: 120_000 });
  const settings = draft ?? state?.settings;
  const valid = settings !== undefined && settings.maxGpuPercent >= 100 && settings.maxGpuPercent <= 200 && settings.nightStartHour !== settings.nightEndHour;
  const update = (patch: Partial<Settings>) => { if (settings) { setDraft({ ...settings, ...patch }); setSaved(false); } };
  const save = async () => {
    if (!settings) return;
    setSaving(true); setError(null); setSaved(false);
    try {
      const response = await apiFetch("/api/operations/tdarr/encoder-passes", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) });
      if (!response.ok) throw new Error(await readApiError(response, "Opslaan is mislukt"));
      setState(await readApiJson<PassState>(response, "Opslaan is mislukt")); setDraft(null); setSaved(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Opslaan is mislukt"); }
    finally { setSaving(false); }
  };
  const hour = (value: number, onChange: (next: number) => void, label: string) => <input aria-label={label} type="number" min={0} max={23} value={value}
    onChange={event => onChange(Number(event.target.value))} />;
  return <details className="ins-fold ins-retries ins-retries--passes">
    <summary><span><strong>Tweede poging met de CPU</strong><small>Alleen voor bewust behouden SDR-bestanden · SVT-AV1 ’s nachts</small></span>
      <b>{state ? state.settings.enabled ? "Ingeschakeld" : "Uitgeschakeld" : "Laden…"}</b></summary>
    <div className="ins-retries__body">
      <p>Voor bestanden die behouden bleven omdat de GPU de kwaliteit niet onder de bronsgrootte haalde. Eerst meet de GPU zonder groottegrens hoeveel ruimte nodig is; ligt dat binnen de grens, dan probeert SVT-AV1 op vier CPU-kernen het opnieuw: alleen tot 1080p, alleen in het nachtvenster en één bestand tegelijk. Tweede passes en gewone omzettingen komen om beurten aan bod. VMAF 95, de groottecontrole en alle andere controles blijven gelden; anders blijft het origineel.</p>
      {settings && <div className="ins-retries__settings">
        <label><input type="checkbox" checked={settings.enabled} onChange={event => update({ enabled: event.target.checked })} /> Tweede passes inschakelen</label>
        <label>SVT-AV1 proberen als de GPU maximaal <input type="number" min={100} max={200} value={settings.maxGpuPercent}
          onChange={event => update({ maxGpuPercent: Number(event.target.value) })} /> % van de bron nodig had</label>
        <label>Nachtvenster van {hour(settings.nightStartHour, value => update({ nightStartHour: value }), "Begin nachtvenster")} tot {hour(settings.nightEndHour, value => update({ nightEndHour: value }), "Einde nachtvenster")} uur</label>
        <button type="button" disabled={saving || !valid} onClick={() => void save()}>{saving ? "Opslaan…" : "Instellingen opslaan"}</button>
      </div>}
      {state && <p role="status">
        GPU-metingen: {total(state, "gpu-measure", "pending")} wachtend, {total(state, "gpu-measure", "finished")} klaar ·
        SVT-AV1: {total(state, "svt-av1", "pending")} wachtend, {total(state, "svt-av1", "finished", "converted")} omgezet, {total(state, "svt-av1", "finished", "retained")} behouden ·
        {state.inNightWindow ? " nu in het nachtvenster" : " nu buiten het nachtvenster"}
      </p>}
      {state && !state.flowReady && <p role="status">De Tdarr-Flow ondersteunt tweede passes nog niet; er wordt niets aangeboden tot de Flow is bijgewerkt.</p>}
      {error && <p role="alert">{error}</p>}{saved && <p role="status">Opgeslagen. De algemene verwerkingspauze blijft gelden.</p>}
      <ol className="ins-retries__attempts">{state?.recent.map(pass => <li key={pass.external_run_id}>
        <strong>{[pass.title, pass.secondary_title].filter(Boolean).join(" · ") || "Onbekend bestand"}</strong>
        <span>{kindLabels[pass.kind]}{pass.gpu_percent !== null ? ` · GPU had ${formatScore(pass.gpu_percent, 0)}% nodig` : ""}
          {pass.output_size_bytes !== null && pass.outcome === "converted" ? ` · ${formatScore(100 - 100 * pass.output_size_bytes / pass.source_size_bytes, 1)}% besparing` : ""}</span>
        <span>{pass.outcome ? outcomeLabels[pass.outcome] ?? pass.outcome : statusLabels[pass.status] ?? pass.status}</span>
      </li>)}</ol>
    </div>
  </details>;
}
