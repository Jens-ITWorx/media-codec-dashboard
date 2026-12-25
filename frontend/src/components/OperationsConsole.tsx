import { useCallback, useEffect, useRef, useState } from "react";

import { OperationalNotifications, type OperationalNotification } from "./OperationalNotifications";
import { formatBytes, formatCount, formatDateTime } from "../lib/formatters";
import { apiFailureMessage, apiFetch, readApiError, readApiJson } from "../lib/auth";

export type OperationsPayload = {
  backups: Array<{ name: string; createdAt: string; sizeBytes: number; valid: boolean; schemaVersion: string | null }>;
  notifications: OperationalNotification[];
  notificationRules: { backlogCountThreshold: number | null; syncFailureEnabled: boolean; updatedAt: string | null };
  security: { accessTokenConfigured: boolean; webhookSecretConfigured: boolean; publicBaseUrlConfigured: boolean; tlsConfigured: boolean; reverseProxyConfigured: boolean };
  sync: { running: boolean; runs: Array<{ id: number; trigger: string; status: string; startedAt: string; completedAt: string | null; importedCount: number | null; warningCount: number }> };
  trends: Array<{ date: string; total: number; av1: number; backlogSizeBytes: number }>;
  integrations: { conversion: { configured: boolean; mode?: "tdarr" | "webhook" | "none" }; tdarr?: { configured: boolean }; audit: unknown[] };
  sourceInstances: Array<{ id: string; kind: string; label: string; enabled: boolean }>;
};

const ACTIVE_SYNC_POLL_MS = 10_000;
const SYNC_STATUS_WORDS: Record<string, string> = { running: "Bezig", succeeded: "Geslaagd", degraded: "Geslaagd met waarschuwingen", failed: "Mislukt" };
/** What started a sync run, in words; a trigger this list does not know is shown as the server sent it. */
const SYNC_TRIGGER_WORDS: Record<string, string> = { manual: "Handmatig", scheduled: "Gepland", startup: "Bij opstart", webhook: "Webhook" };

async function loadOperations(): Promise<OperationsPayload> {
  const response = await apiFetch("/api/operations");
  if (!response.ok) throw new Error(apiFailureMessage(response, "De beheerinformatie kon niet worden geladen"));
  const payload = await readApiJson<Partial<OperationsPayload>>(response, "De beheerinformatie kon niet worden geladen");
  if (!payload.sync || !Array.isArray(payload.backups) || !payload.security) {
    throw new Error("De beheerinformatie is onvolledig");
  }
  payload.notificationRules ??= { backlogCountThreshold: null, syncFailureEnabled: true, updatedAt: null };
  return payload as OperationsPayload;
}

async function loadOperationsStatus(signal: AbortSignal): Promise<Pick<OperationsPayload, "sync">> {
  const response = await apiFetch("/api/operations/status", { signal });
  if (!response.ok) throw new Error(apiFailureMessage(response, "De beheerstatus kon niet worden geladen"));
  const payload = await readApiJson<Partial<Pick<OperationsPayload, "sync">>>(response, "De beheerstatus kon niet worden geladen");
  if (!payload.sync || !Array.isArray(payload.sync.runs)) {
    throw new Error("De syncstatus is onvolledig");
  }
  return payload as Pick<OperationsPayload, "sync">;
}

function TrendChart({ data }: { data: OperationsPayload["trends"] }) {
  const points = data.slice(-30);
  if (points.length < 2) return <p className="ins-empty">Trends verschijnen na twee dagelijkse momentopnames.</p>;
  const max = Math.max(...points.map((point) => point.total), 1);
  const path = points.map((point, index) => {
    const x = (index / (points.length - 1)) * 100;
    const y = 38 - (point.av1 / max) * 34;
    return `${index === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
  }).join(" ");
  return (
    <div className="ins-trend">
      <svg aria-label="AV1-verloop van de bibliotheek" preserveAspectRatio="none" role="img" viewBox="0 0 100 40">
        <path className="ins-trend__area" d={`${path} L 100 40 L 0 40 Z`} />
        <path className="ins-trend__line" d={path} />
      </svg>
      <div><span>{points[0]?.date}</span><strong>{formatCount(points.at(-1)?.av1 ?? 0)} AV1</strong><span>{points.at(-1)?.date}</span></div>
    </div>
  );
}

export function OperationsConsole() {
  const [data, setData] = useState<OperationsPayload | null>(null);
  const [busy, setBusy] = useState<"backup" | "rules" | "sync" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoreName, setRestoreName] = useState("");
  const [restoreConfirmation, setRestoreConfirmation] = useState("");
  const [backlogThreshold, setBacklogThreshold] = useState("");
  const [syncFailureEnabled, setSyncFailureEnabled] = useState(true);
  const [notificationRulesDirty, setNotificationRulesDirty] = useState(false);
  const notificationRulesDirtyRef = useRef(false);
  const notificationRulesRevisionRef = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const payload = await loadOperations();
      setData(payload);
      if (!notificationRulesDirtyRef.current) {
        setBacklogThreshold(payload.notificationRules.backlogCountThreshold?.toString() ?? "");
        setSyncFailureEnabled(payload.notificationRules.syncFailureEnabled);
      }
      setError(null);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Beheerinformatie niet beschikbaar"); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!data?.sync.running) {
      return;
    }

    let cancelled = false;
    let timeoutId = 0;
    let activeController: AbortController | null = null;

    const poll = async () => {
      let continuePolling = true;
      if (document.hidden) {
        timeoutId = window.setTimeout(() => void poll(), ACTIVE_SYNC_POLL_MS);
        return;
      }
      const controller = new AbortController();
      activeController = controller;

      try {
        const payload = await loadOperationsStatus(controller.signal);
        if (cancelled) return;
        setData((current) => current ? { ...current, sync: payload.sync } : current);
        if (!payload.sync.running) {
          continuePolling = false;
          await refresh();
        }
      } catch (caught) {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Syncstatus niet beschikbaar");
        }
      }

      if (!cancelled && continuePolling) {
        timeoutId = window.setTimeout(() => void poll(), ACTIVE_SYNC_POLL_MS);
      }
    };

    timeoutId = window.setTimeout(() => void poll(), ACTIVE_SYNC_POLL_MS);
    return () => {
      cancelled = true;
      activeController?.abort();
      window.clearTimeout(timeoutId);
    };
  }, [data?.sync.running, refresh]);

  async function execute(action: "backup" | "sync") {
    setBusy(action);
    try {
      const response = await apiFetch(action === "backup" ? "/api/operations/backups" : "/api/operations/sync", { method: "POST" });
      if (!response.ok) throw new Error(await readApiError(response, "De synchronisatie kon niet worden gestart"));
      await refresh();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "De actie is mislukt"); }
    finally { setBusy(null); }
  }

  async function restore() {
    if (!restoreName || restoreConfirmation !== "RESTORE") return;
    setBusy("backup");
    try {
      const response = await apiFetch("/api/operations/restore", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: restoreName, confirm: restoreConfirmation }),
      });
      if (!response.ok) throw new Error(await readApiError(response, "Het herstelpunt werd geweigerd"));
      setError("Herstel klaargezet. De dienst herstart met het gecontroleerde herstelpunt.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Het herstel is mislukt"); }
    finally { setBusy(null); }
  }

  async function saveNotificationRules() {
    const parsed = backlogThreshold.trim() === "" ? null : Number(backlogThreshold);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed <= 0)) { setError("De inventarisdrempel moet een positief geheel getal zijn."); return; }
    const submittedRevision = notificationRulesRevisionRef.current;
    setBusy("rules");

    try {
      const response = await apiFetch("/api/operations/notification-rules", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ backlogCountThreshold: parsed, syncFailureEnabled }),
      });

      if (!response.ok) {
        throw new Error("De meldingsregels konden niet worden opgeslagen.");
      }

      if (notificationRulesRevisionRef.current === submittedRevision) {
        notificationRulesDirtyRef.current = false;
        setNotificationRulesDirty(false);
      }
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "De meldingsregels konden niet worden opgeslagen.");
    } finally {
      setBusy(null);
    }
  }

  if (!data) return <article aria-live="polite" className="ins-ops"><p role={error ? "alert" : "status"}>{error ?? "Platformbeheer laden…"}</p>{error ? <button onClick={() => void refresh()} type="button">Opnieuw proberen</button> : null}</article>;
  const latestRun = data.sync.runs[0];
  const latestBackup = data.backups[0];
  const securityChecks = Object.values(data.security).filter(Boolean).length;

  return (
    <section className="ins-ops">
      <div className="ins-ops__head">
        <div><p className="ins-label">Beheer en herstel</p><h2>Continuïteit en geavanceerd beheer</h2><p>Synchronisatie, herstelpunten en integraties zonder de serverconsole te openen.</p></div>
        <div className="ins-ops__actions">
          <button disabled={busy !== null || data.sync.running} onClick={() => void execute("sync")} type="button">{busy === "sync" ? "Starten…" : "Volledige sync"}</button>
          <button disabled={busy !== null} onClick={() => void execute("backup")} type="button">{busy === "backup" ? "Valideren…" : "Backup maken"}</button>
        </div>
      </div>
      {error ? <p className="ins-error" role="alert">{error}</p> : null}
      <div className="ins-kpis">
        <article><span>Laatste sync</span><strong>{latestRun ? SYNC_STATUS_WORDS[latestRun.status] ?? "Status onbekend" : "Nog geen sync"}</strong><small>{formatDateTime(latestRun?.completedAt ?? latestRun?.startedAt)}</small></article>
        <article><span>Herstelpunt</span><strong>{latestBackup?.valid ? "Bestandscontrole geslaagd" : "Niet gereed"}</strong><small>{latestBackup ? `${formatBytes(latestBackup.sizeBytes)} | ${formatDateTime(latestBackup.createdAt)}` : "Maak de eerste backup"}</small><small>Een geldige backup bewijst geen geslaagde hersteloefening. Laatste bewezen hersteloefening: niet geregistreerd.</small></article>
        <article><span>Beveiliging</span><strong>{securityChecks}/5 controles</strong><small>Toegang, webhook, proxy, publieke URL en TLS</small></article>
        <article><span>Bronprofielen</span><strong>{data.sourceInstances.length}</strong><small>Geconfigureerde connectorinstanties</small></article>
      </div>
      <OperationalNotifications items={data.notifications ?? []} />
      <details className="ins-fold">
        <summary><span><small>Geavanceerd beheer</small><strong>Trends, herstelpunten en meldingsregels</strong></span><b>Open beheer</b></summary>
        <div className="ins-blocks">
        <article className="ins-block"><div className="ins-block__head"><h3>AV1-voortgang</h3><span>90 dagen</span></div><TrendChart data={data.trends} /></article>
        <article className="ins-block"><div className="ins-block__head"><h3>Recente synchronisaties</h3><span>{data.sync.running ? "Bezig" : "Gereed"}</span></div><div className="ins-list">{data.sync.runs.slice(0, 5).map((run) => <div key={run.id}><span className={`ins-dot ins-dot--${run.status}`} /><span className="sr-only">{SYNC_STATUS_WORDS[run.status] ?? "Status onbekend"}</span><p><strong>{SYNC_TRIGGER_WORDS[run.trigger] ?? run.trigger}</strong><small>{formatDateTime(run.startedAt)}</small></p><b aria-hidden={run.importedCount == null ? "true" : undefined}>{run.importedCount == null ? SYNC_STATUS_WORDS[run.status] ?? "Status onbekend" : `${formatCount(run.importedCount)} ingelezen`}</b></div>)}</div></article>
        <article className="ins-block"><div className="ins-block__head"><h3>Integraties</h3><span>{data.integrations.conversion.mode === "tdarr" ? "Rechtstreeks" : "Optioneel"}</span></div><dl className="ins-kv"><div><dt>Tdarr-verwerking</dt><dd>{data.integrations.conversion.mode === "tdarr" ? "Rechtstreeks beheer" : data.integrations.conversion.configured ? "Overdracht via webhook (oude koppeling)" : "Niet geconfigureerd"}</dd></div><div><dt>Sonarr / Radarr</dt><dd>Alleen-lezen</dd></div><div><dt>Veilig aanbieden</dt><dd>Kwaliteitsgate + preview</dd></div></dl></article>
        <article className="ins-block ins-block--wide"><div className="ins-block__head"><h3>Geverifieerde herstelpunten</h3><span>{data.backups.length} beschikbaar</span></div>
          {data.backups.length > 0 ? <div className="ins-restore"><select aria-label="Herstelpunt" onChange={(event) => setRestoreName(event.target.value)} value={restoreName}><option value="">Selecteer een backup</option>{data.backups.slice(0, 10).map((backup) => <option disabled={!backup.valid} key={backup.name} value={backup.name}>{formatDateTime(backup.createdAt)} | {formatBytes(backup.sizeBytes)} | {backup.schemaVersion ?? "onbekend schema"} | {backup.valid ? "geverifieerd" : "ongeldig"}</option>)}</select><input aria-label="Herstelbevestiging" onChange={(event) => setRestoreConfirmation(event.target.value)} placeholder="Typ RESTORE" value={restoreConfirmation} /><button disabled={!restoreName || restoreConfirmation !== "RESTORE" || busy !== null} onClick={() => void restore()} type="button">Herstel voorbereiden</button></div> : <p className="ins-empty">Maak eerst een backup om een herstelactie te kunnen voorbereiden.</p>}
          <p className="ins-note">Een herstelactie maakt eerst een veiligheidskopie, herstart de service en bevat nooit bronreferenties.</p>
        </article>
        <article className="ins-block ins-block--wide"><div className="ins-block__head"><h3>Meldingsregels</h3><span>Serverinstellingen</span></div><div className="ins-rule"><label><span>Meld wanneer de niet-AV1-inventaris dit aantal bereikt</span><input inputMode="numeric" min="1" onChange={(event) => { notificationRulesRevisionRef.current += 1; notificationRulesDirtyRef.current = true; setNotificationRulesDirty(true); setBacklogThreshold(event.target.value); }} placeholder="Uitgeschakeld" type="number" value={backlogThreshold} /></label><label className="ins-toggle"><input checked={syncFailureEnabled} onChange={(event) => { notificationRulesRevisionRef.current += 1; notificationRulesDirtyRef.current = true; setNotificationRulesDirty(true); setSyncFailureEnabled(event.target.checked); }} type="checkbox" /><span><strong>Mislukte synchronisatie</strong><small>Waarschuw zodra een volledige sync faalt.</small></span></label><button disabled={busy !== null || !notificationRulesDirty} onClick={() => void saveNotificationRules()} type="button">{busy === "rules" ? "Opslaan…" : "Regels opslaan"}</button></div><p className="ins-note">De inventarisdrempel is alleen een melding en nooit conversietoestemming. Leeg laten schakelt die drempel uit.</p></article>
        </div>
      </details>
    </section>
  );
}
