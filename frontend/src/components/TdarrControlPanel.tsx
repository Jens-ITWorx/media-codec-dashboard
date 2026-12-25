import { useEffect, useMemo, useRef, useState } from "react";

import { useVisiblePolling } from "../hooks/useVisiblePolling";
import { apiFailureMessage, apiFetch, readApiJson } from "../lib/auth";
import { fetchQualitySelection } from "../lib/api";
import { countWords, formatBinaryBytes, formatBytes, formatCount, formatDateTime, formatFreeStorage, titleWithEpisode, formatCodec } from "../lib/formatters";
import { formatUnknownCount, getTdarrLiveCounts } from "../lib/tdarrStatus";
import { VerifiedCompletionAction } from "./VerifiedCompletionAction";
import type { QualityControlItem, QualityPilotSelection, TdarrQueueItem, TdarrWorkspace } from "../lib/types";
import { getProcessingQueueStatus, type ProcessingQueueStatus } from "../lib/statusDictionary";

type PreviewItem = {
  id: number;
  title: string;
  source: string;
  codec: string;
  tdarrPath?: string;
  tdarrLibraryId?: string;
  tdarrLibraryName?: string;
  tdarrIndexed?: boolean;
  tdarrDecision?: string | null;
};

type Preview = { batchId: string; items: PreviewItem[]; status: string };
type Message = { text: string; tone: "info" | "success" | "warning" | "error" };
type ReconciliationState = {
  status: "healthy" | "degraded" | "action-required";
  active: number;
  stale: number;
  unknown: number;
  failedChecks: number;
  oldestActiveAt: string | null;
  blockers: string[];
  checkedAt: string | null;
};
type OperationalTdarrWorkspace = Omit<TdarrWorkspace, "automation"> & {
  operationalStatus?: "healthy" | "degraded" | "blocked" | "action-required";
  reconciliation?: ReconciliationState | null;
  automation?: (NonNullable<TdarrWorkspace["automation"]> & {
    storage?: {
      availableBytes: number | null;
      minimumFreeBytes: number;
      reservedForBatchBytes: number;
      safe: boolean;
    };
  }) | null;
};

type PrimaryStatus = {
  eyebrow: string;
  title: string;
  description: string;
  tone: "success" | "warning" | "error" | "neutral";
};

const PILOT_BATCH_SIZE = 10;
const EMPTY_REPORT_IDS: string[] = [];

// Same words as every other queue view; the tone keeps this panel's colour classes.
const QUEUE_TONE_CLASS: Record<ProcessingQueueStatus["tone"], string> = {
  handoff: "submitted", queue: "queued", active: "processing", complete: "completed", attention: "failed", unknown: "unknown",
};
function queuePresentation(item: TdarrQueueItem): { label: string; tone: string } {
  const status = getProcessingQueueStatus(item);
  const tone = status.label === "Behouden" ? "preserved" : status.label.startsWith("Later ") ? "resolved" : QUEUE_TONE_CLASS[status.tone];
  return { label: status.label, tone };
}

function operationalPresentation(status: OperationalTdarrWorkspace["operationalStatus"]): { label: string; tone: Message["tone"] } {
  if (status === "action-required") return { label: "Actie nodig", tone: "error" };
  if (status === "blocked") return { label: "Geblokkeerd", tone: "warning" };
  if (status === "degraded") return { label: "Beperkt beschikbaar", tone: "warning" };
  return { label: "Operationeel gezond", tone: "success" };
}

function primaryStatus(workspace: OperationalTdarrWorkspace | null): PrimaryStatus {
  if (!workspace) {
    return {
      eyebrow: "Status controleren",
      title: "Tdarr-status wordt opgehaald",
      description: "De verbinding, automatische werkvoorraad en kwaliteitsgate worden gecontroleerd.",
      tone: "neutral",
    };
  }
  if (!workspace.configured || !workspace.reachable) {
    return {
      eyebrow: "Actie nodig",
      title: "Tdarr is niet beschikbaar",
      description: workspace.error ?? "Controleer de Tdarr-verbinding voordat nieuwe verwerking kan starten.",
      tone: "error",
    };
  }
  if (workspace.qualityReporting?.ready !== true) {
    return {
      eyebrow: "Veilig geblokkeerd",
      title: "De kwaliteitsgate houdt nieuwe verwerking tegen",
      description: "Tdarr is bereikbaar, maar niet elke toegewezen flow kan het eindresultaat veilig terugrapporteren.",
      tone: "warning",
    };
  }
  if (workspace.automation?.lastErrorCode === "gpu" && workspace.operationalStatus !== "action-required") {
    return {
      eyebrow: "Wacht even",
      title: "Omzettingen wachten op de grafische kaart",
      description: "Andere programma's houden haar geheugen bezet. Zodra er genoeg vrij is, gaat de werkvoorraad vanzelf verder.",
      tone: "warning",
    };
  }
  if (workspace.automation?.lastError || workspace.operationalStatus === "action-required") {
    return {
      eyebrow: "Actie nodig",
      title: "Automatische verwerking vraagt aandacht",
      description: "Een operationele controle blokkeert de normale doorstroming. De melding hieronder toont de concrete oorzaak en volgende stap.",
      tone: "error",
    };
  }
  if (workspace.automation?.enabled) {
    const maintenanceCopy = workspace.automation.maintenanceActive === false
      ? "De ingestelde verwerkingstijd is momenteel niet actief."
      : `${workspace.automation.pendingReady === 1 ? "1 bestand wacht" : `${formatCount(workspace.automation.pendingReady)} bestanden wachten`} op toelating; de buffer staat op ${formatCount(workspace.automation.active)}/${formatCount(workspace.automation.maxActive)}.`;
    return {
      eyebrow: "Automatisch actief",
      title: "De werkvoorraad loopt vanzelf door",
      description: maintenanceCopy,
      tone: workspace.operationalStatus === "degraded" ? "warning" : "success",
    };
  }
  return {
    eyebrow: "Handmatige modus",
    title: "Nieuwe taken worden niet automatisch gestart",
    description: "Bestaande Tdarr-status blijft zichtbaar. Gebruik de handmatige bediening hieronder of schakel automatische verwerking in bij Verwerking.",
    tone: "warning",
  };
}

/** `onMutated` asks the signal (strip, sentence, Te doen) to be read again after a confirmed handoff, reconciliation or queue refresh. */
export function TdarrControlPanel({ ready, initialReportIds = EMPTY_REPORT_IDS, onMutated }: { ready: QualityControlItem[]; initialReportIds?: string[]; onMutated?: () => void }) {
  const [workspace, setWorkspace] = useState<OperationalTdarrWorkspace | null>(null);
  const workspaceRead = useRef(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [indeterminateBatchId, setIndeterminateBatchId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"connect" | "preview" | "submit" | "refresh" | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [qualitySelection, setQualitySelection] = useState<QualityPilotSelection | null>(null);
  const [selectionLoading, setSelectionLoading] = useState(initialReportIds.length > 0);

  /** Resolves false when the read failed, so a background poll can back off. */
  async function loadConnection(signal?: AbortSignal, background = false): Promise<boolean> {
    if (!background) setBusy("connect");
    // Every write of the workspace takes a new number: an older read that answers late never overwrites a newer one.
    const read = ++workspaceRead.current;
    try {
      const response = await apiFetch("/api/operations/tdarr", { signal });
      if (!response.ok) throw new Error(apiFailureMessage(response, "De Tdarr-koppeling kon niet worden gecontroleerd"));
      const next = await readApiJson<OperationalTdarrWorkspace>(response, "De Tdarr-koppeling kon niet worden gecontroleerd");
      if (read === workspaceRead.current) setWorkspace(next);
      return true;
    } catch (error) {
      if (signal?.aborted) return false;
      // A failed background read keeps the last answer and does not replace the panel's own message.
      if (background) return false;
      setMessage({ text: error instanceof Error ? error.message : "De Tdarr-verbindingscontrole is mislukt.", tone: "error" });
      return false;
    } finally {
      if (!signal?.aborted && !background) setBusy(null);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadConnection(controller.signal);
    return () => controller.abort();
  }, []);
  // Keep the counts in step with the stage strip; never while an action of this panel is running.
  useVisiblePolling(async () => {
    if (busy) return;
    if (!(await loadConnection(undefined, true))) throw new Error("Tdarr-status onbekend");
  }, { enabled: true, intervalMs: 15_000, maxIntervalMs: 60_000 });

  useEffect(() => {
    if (initialReportIds.length === 0) {
      setQualitySelection(null);
      setSelectionLoading(false);
      return;
    }
    const controller = new AbortController();
    setSelectionLoading(true);
    void fetchQualitySelection(initialReportIds, controller.signal).then((selection) => {
      setQualitySelection(selection);
      setPreview(null);
      setConfirmed(false);
      setSelected(new Set(selection.ready.flatMap((item) => item.mediaId == null ? [] : [item.mediaId])));
      if (selection.blocked.length > 0 || selection.missing.length > 0) {
        setMessage({ text: `${formatCount(selection.ready.length)} geselecteerd; ${formatCount(selection.blocked.length)} geblokkeerd en ${formatCount(selection.missing.length)} niet gekoppeld.`, tone: "warning" });
      }
    }).catch((error) => {
      if (!controller.signal.aborted) setMessage({ text: error instanceof Error ? error.message : "De kwaliteitsselectie kon niet worden gekoppeld.", tone: "error" });
    }).finally(() => {
      if (!controller.signal.aborted) setSelectionLoading(false);
    });
    return () => controller.abort();
  }, [initialReportIds.join("|")]);

  const candidates = useMemo(() => {
    if (selectionLoading) return [];
    if (qualitySelection) return qualitySelection.ready.filter((item) => item.mediaId != null);
    const unique = new Map<number, QualityControlItem>();
    for (const item of ready) {
      if (item.mediaId != null) unique.set(item.mediaId, item);
    }
    return [...unique.values()];
  }, [qualitySelection, ready, selectionLoading]);

  const selectedItems = useMemo(
    () => candidates.filter((item): item is QualityControlItem & { mediaId: number } => item.mediaId !== null && selected.has(item.mediaId)),
    [candidates, selected],
  );

  function toggle(mediaId: number) {
    setPreview(null);
    setConfirmed(false);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(mediaId)) next.delete(mediaId); else if (next.size < PILOT_BATCH_SIZE) next.add(mediaId);
      return next;
    });
  }

  async function createPreview() {
    if (selectedItems.length === 0) return;
    setBusy("preview");
    setMessage(null);
    setConfirmed(false);
    try {
      const response = await apiFetch("/api/operations/conversion-preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mediaIds: selectedItems.map((item) => item.mediaId) }),
      });
      const payload = await readApiJson<Preview & { error?: string }>(response, "De Tdarr-voorcontrole gaf geen bruikbaar antwoord");
      if (!response.ok) throw new Error(payload.error ?? "De Tdarr-voorcontrole is mislukt.");
      setPreview(payload);
    } catch (error) {
      setPreview(null);
      setMessage({ text: error instanceof Error ? error.message : "De Tdarr-voorcontrole is mislukt.", tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function submit() {
    if (!preview || !confirmed) return;
    setBusy("submit");
    setMessage(null);
    try {
      const response = await apiFetch("/api/operations/conversion-handoff", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ batchId: preview.batchId, confirm: "SUBMIT" }),
      });
      const payload = await readApiJson<{ submitted?: number; error?: string; status?: string; batchId?: string; recovered?: boolean }>(response, "Tdarr gaf geen bruikbaar antwoord op de overdracht");
      if (!response.ok) {
        if (payload.status === "indeterminate" && payload.batchId) setIndeterminateBatchId(payload.batchId);
        throw new Error(payload.error ?? "Verzenden naar Tdarr is mislukt.");
      }
      setMessage({
        text: payload.recovered
          ? `${countWords(payload.submitted ?? preview.items.length, "bestand", "bestanden")} in Tdarr teruggevonden en veilig opnieuw aan de lokale opvolging gekoppeld.`
          : `${countWords(payload.submitted ?? preview.items.length, "bestand", "bestanden")} door Tdarr aanvaard.`,
        tone: "success",
      });
      setSelected(new Set());
      setPreview(null);
      setConfirmed(false);
      setIndeterminateBatchId(null);
      onMutated?.();
      await loadConnection();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Verzenden naar Tdarr is mislukt.", tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function reconcile(outcome: "DELIVERED" | "NOT_DELIVERED") {
    if (!indeterminateBatchId) return;
    setBusy("submit");
    setMessage(null);
    try {
      const confirm = outcome === "DELIVERED" ? "CONFIRM_DELIVERED" : "CONFIRM_NOT_DELIVERED";
      const response = await apiFetch(`/api/operations/conversion-handoff/${indeterminateBatchId}/reconcile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ outcome, confirm }),
      });
      const payload = await readApiJson<{ error?: string; trackingWarning?: string | null }>(response, "De overdrachtsstatus gaf geen bruikbaar antwoord");
      if (!response.ok) throw new Error(payload.error ?? "De overdrachtsstatus kon niet worden verzoend.");
      setMessage({
        text: payload.trackingWarning
          ? `Overdracht verzoend, maar de opvolging vereist aandacht: ${payload.trackingWarning}`
          : outcome === "DELIVERED" ? "Overdracht bevestigd en wachtrijopvolging hersteld." : "Geen overdracht bevestigd; deze selectie kan opnieuw worden gecontroleerd.",
        tone: payload.trackingWarning ? "warning" : "success",
      });
      setIndeterminateBatchId(null);
      onMutated?.();
      if (outcome === "DELIVERED") await loadConnection();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "De overdrachtsstatus kon niet worden verzoend.", tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function refreshQueue() {
    setBusy("refresh");
    setMessage(null);
    try {
      const response = await apiFetch("/api/operations/tdarr/refresh", { method: "POST" });
      const payload = await readApiJson<OperationalTdarrWorkspace & { error?: string }>(response, "De Tdarr-wachtrij gaf geen bruikbaar antwoord");
      if (!response.ok) throw new Error(payload.error ?? "Vernieuwen van de wachtrij is mislukt.");
      workspaceRead.current += 1;
      setWorkspace(payload);
      onMutated?.();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Vernieuwen van de wachtrij is mislukt.", tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  const libraries = workspace?.libraries ?? [];
  const nodes = workspace?.nodes ?? [];
  const tdarrCounts = getTdarrLiveCounts(workspace);
  const queueStatusUnknown = !tdarrCounts.reachable;
  const queue = tdarrCounts.reachable ? workspace?.queue ?? [] : [];
  const activeQueue = queueStatusUnknown ? null : queue.filter((item) => !["completed", "failed"].includes(item.status)).length;
  const queuedCount = tdarrCounts.queued;
  const connectionLabel = !workspace ? "Controleren" : !workspace.configured ? "Niet ingesteld" : workspace.reachable ? "Verbonden" : "Niet beschikbaar";
  const qualityReporting = workspace?.qualityReporting;
  const qualityReady = qualityReporting?.ready === true;
  const operational = operationalPresentation(workspace?.operationalStatus);
  const status = primaryStatus(workspace);
  const automation = tdarrCounts.reachable ? workspace?.automation : null;
  const availableSlots = automation ? Math.max(0, automation.maxActive - automation.active) : null;
  const storage = automation?.storage;
  const storageFloorLabel = storage?.minimumFreeBytes
    ? `${formatBinaryBytes(storage.minimumFreeBytes)} veiligheidsvloer (${formatBytes(storage.minimumFreeBytes)})`
    : null;
  const storageReserveBytes = storage?.reservedForBatchBytes ?? 0;
  const batchReserveLabel = storageReserveBytes > 0
    ? ` + ${formatBytes(storageReserveBytes)} batchreserve`
    : "";
  const storageLabel = queueStatusUnknown
    ? "Status onbekend"
    : storage?.availableBytes == null
    ? "Nog niet gemeten"
    : `${formatFreeStorage({ ...storage, availableBytes: storage.availableBytes })}${storageFloorLabel ? ` · ${storageFloorLabel}${batchReserveLabel}` : ""}`;

  return (
    <section className="tdarr-control" aria-labelledby="tdarr-control-title">
      <header className="tdarr-control__header">
        <div>
          <p className="panel__meta">Handmatige uitzondering</p>
          <h2 id="tdarr-control-title">Gericht controleren of versnellen</h2>
          <p>Normaal hoef je hier niets te doen. De automatische werkvoorraad kiest en vult Tdarr zelf; deze bediening is voor een bewuste test of een specifieke goedgekeurde bron.</p>
        </div>
        <div className={`tdarr-connection tdarr-connection--${workspace?.reachable ? "online" : "offline"}`}>
          <span aria-hidden="true" />
          <div><strong>{connectionLabel}</strong><small>{workspace?.version ? `Tdarr ${workspace.version}` : workspace?.error ?? "Verbinding controleren…"}</small></div>
          <button disabled={busy !== null} onClick={() => void loadConnection()} type="button">Controleer</button>
        </div>
      </header>

      <section className={`tdarr-primary-status tdarr-primary-status--${status.tone}`} aria-label="Automatische verwerkingsstatus">
        <div className="tdarr-primary-status__copy">
          <span>{status.eyebrow}</span>
          <h3>{status.title}</h3>
          <p>{status.description}</p>
          {automation?.lastRunAt ? <small>Laatste automatische controle: {formatDateTime(automation.lastRunAt)}</small> : null}
        </div>
        <dl className="tdarr-primary-status__metrics">
          <div><dt>Klaar</dt><dd>{automation ? formatCount(automation.pendingReady) : queueStatusUnknown ? "—" : formatCount(candidates.length)}</dd><small>wacht op toelating</small></div>
          <div><dt>In wachtrij</dt><dd>{formatUnknownCount(queuedCount)}</dd><small>platformtaken</small></div>
          <div><dt>Bezig</dt><dd>{formatUnknownCount(tdarrCounts.transcoding)}</dd><small>actieve verwerking</small></div>
          <div><dt>Vrije buffer</dt><dd>{availableSlots == null ? "–" : formatCount(availableSlots)}</dd><small>{storageLabel}</small></div>
        </dl>
      </section>

      {workspace?.operationalStatus && workspace.operationalStatus !== "healthy" ? (
        <div className={`tdarr-message tdarr-message--${operational.tone}`} role={operational.tone === "error" ? "alert" : "status"}>
          <strong>{operational.label}.</strong>{" "}
          {workspace.reconciliation?.blockers.length
            ? workspace.reconciliation.blockers.join(" ")
            : workspace.automation?.lastError
              ? workspace.automation.lastError
              : workspace.operationalStatus === "blocked"
                ? "Automatische admission staat bewust uit; bestaande Tdarr-status blijft zichtbaar."
                : "De verwerking werkt, maar één of meer controles vragen aandacht."}
        </div>
      ) : null}

      {workspace?.reachable && !qualityReady ? (
        <p className="tdarr-message tdarr-message--warning" role="alert">
          Tdarr is bereikbaar, maar de kwaliteitsrapportage na de encode is onvolledig{qualityReporting?.missingLibraries.length ? ` voor ${qualityReporting.missingLibraries.join(", ")}` : ""}. Verzenden blijft veilig geblokkeerd tot elke toegewezen flow de geverifieerde reporter en het foutpad bevat.
        </p>
      ) : null}

      {message ? <p className={`tdarr-message tdarr-message--${message.tone}`} role={message.tone === "error" ? "alert" : "status"}>{message.text}</p> : null}
      {indeterminateBatchId ? (
        <div className="tdarr-recovery" role="alert">
          <div><strong>De aanvaarding door Tdarr is onzeker</strong><p>Open Tdarr en zoek naar de exacte paden van de batch. Registreer daarna wat werkelijk gebeurde; automatisch opnieuw proberen blijft geblokkeerd tot dit is opgelost.</p></div>
          <div><button disabled={busy !== null} onClick={() => void reconcile("DELIVERED")} type="button">Ik vond de batch in Tdarr</button><button disabled={busy !== null} onClick={() => void reconcile("NOT_DELIVERED")} type="button">De batch is afwezig</button></div>
        </div>
      ) : null}

      <div className="tdarr-queue tdarr-queue--primary">
        <div className="tdarr-stage__heading">
          <div><span aria-hidden="true">↻</span><div><strong>Wat gebeurt er nu?</strong><small>Recente handoffs uit dit platform, van wachtrij tot definitief besluit</small></div></div>
          <button disabled={busy !== null || !workspace?.configured} onClick={() => void refreshQueue()} type="button">{busy === "refresh" ? "Vernieuwen…" : "Status vernieuwen"}</button>
        </div>
        {queueStatusUnknown ? (
          <div className="tdarr-empty">
            <strong>Tdarr-status onbekend</strong>
            <p>De verbinding is niet bevestigd; deze lijst kan daarom niet vaststellen of er overdrachten actief zijn of dat de wachtrij leeg is.</p>
          </div>
        ) : queue.length === 0 ? (
          <div className="tdarr-empty">
            <strong>{automation?.enabled ? "De automatische buffer wacht op nieuwe veilige kandidaten" : "Nog geen overdrachten vanuit het dashboard"}</strong>
            <p>{automation?.enabled ? "Dat is normaal wanneer er tijdelijk niets klaarstaat of alle beschikbare plaatsen al zijn verwerkt. Nieuwe goedgekeurde bestanden worden vanzelf opnieuw beoordeeld." : "Bestaande Tdarr-taken blijven onaangeroerd; deze lijst volgt alleen batches die vanuit dit platform zijn verzonden."}</p>
          </div>
        ) : (
          <div className="tdarr-queue__list">
            {queue.map((item) => {
              const presentation = queuePresentation(item);
              return (
                <article key={item.id}>
                  <span className={`tdarr-queue__status tdarr-queue__status--${presentation.tone}`}>{presentation.label}</span>
                  <div><strong>{titleWithEpisode(item.title, item.sourcePath)}</strong><small>{item.tdarrLibraryName} · {item.failureCause?.summary ?? item.tdarrStatus ?? "Eerste statuscontrole afwachten"}</small></div>
                  <time dateTime={item.lastCheckedAt ?? item.submittedAt}>{formatDateTime(item.lastCheckedAt ?? item.submittedAt)}</time>
                  {item.error ? <p>{item.error}</p> : null}
                  {item.terminalOutcome === "failed" && item.status === "failed" && !item.laterOutcome ? <VerifiedCompletionAction queueItemId={item.id} onApplied={() => { void loadConnection(undefined, true); onMutated?.(); }} /> : null}
                </article>
              );
            })}
          </div>
        )}
      </div>

      <details className="tdarr-technical-status">
        <summary>
          <span><strong>Technische status</strong><small>Connector, workers, flowrapportage en reconciliatie</small></span>
          <b>{workspace?.reachable && qualityReady ? "Gereed" : "Controleren"}</b>
        </summary>
        <div className="tdarr-health-grid">
          <article><span>Bibliotheken</span><strong>{queueStatusUnknown ? "—" : formatCount(libraries.length)}</strong><small>{queueStatusUnknown ? "Tdarr-status niet bevestigd" : libraries.map((library) => library.name).join(" · ") || "Geen bibliotheken gevonden"}</small></article>
          <article><span>Verwerkingscapaciteit</span><strong>{queueStatusUnknown ? "—" : formatCount(nodes.reduce((sum, node) => sum + node.workers, 0))}</strong><small>{queueStatusUnknown ? "Workers niet bevestigd" : nodes.length > 0 ? `${countWords(nodes.reduce((sum, node) => sum + (node.gpuWorkers ?? 0), 0), "GPU-slot", "GPU-slots")} · ${nodes.reduce((sum, node) => sum + (node.activeWorkers ?? 0), 0)} actief` : "Geen verbonden nodes"}</small></article>
          <article><span>Kwaliteitspoort</span><strong>{!workspace?.reachable ? "—" : qualityReady ? "Gereed" : "Controle"}</strong><small>{!workspace?.reachable ? "Rapportage niet bevestigd" : qualityReporting ? `${qualityReporting.configuredFlows}/${qualityReporting.requiredFlows} toegewezen flows geverifieerd` : "Flow-rapportage controleren"}</small></article>
          <article><span>Actieve overdrachten</span><strong>{formatUnknownCount(activeQueue)}</strong><small>{workspace?.reachable && workspace.reconciliation ? `${formatCount(workspace.reconciliation.stale)} stale · ${formatCount(workspace.reconciliation.unknown)} onduidelijk` : queueStatusUnknown ? "Tdarr-status niet bevestigd" : "Afzonderlijk gevolgd van kwaliteitsgoedkeuring"}</small></article>
          <article><span>Handmatig beschikbaar</span><strong>{formatCount(candidates.length)}</strong><small>Alleen kwaliteitsgoedgekeurde bronnen</small></article>
        </div>
        {workspace?.reconciliation?.checkedAt ? <p className="tdarr-technical-status__foot">Laatste reconciliatie: {formatDateTime(workspace.reconciliation.checkedAt)}.</p> : null}
      </details>

      {selectionLoading ? (
        <div className="tdarr-pilot-origin"><span>Kwaliteitspoort</span><div><strong>Selectie wordt opnieuw gevalideerd…</strong><small>Identiteit, bronstatus en Tdarr-toelating worden gecontroleerd. Er wordt nog niets aangeboden.</small></div></div>
      ) : qualitySelection ? (
        <div className="tdarr-pilot-origin"><span>Uit kwaliteitsstudio</span><div><strong>{countWords(qualitySelection.ready.length, "bestand", "bestanden")} veilig gekoppeld en geselecteerd</strong><small>{qualitySelection.blocked.length > 0 || qualitySelection.missing.length > 0 ? `${formatCount(qualitySelection.blocked.length)} geblokkeerd · ${formatCount(qualitySelection.missing.length)} niet gevonden` : "De selectie is intact overgedragen; Tdarr controleert paden en geschiktheid hierna nogmaals."}</small></div></div>
      ) : null}

      <div className="tdarr-stage">
        <div className="tdarr-stage__heading">
          <div><span>1</span><div><strong>Kies alleen wat je bewust wilt versnellen</strong><small>Maximaal {PILOT_BATCH_SIZE} bestanden; automatische verwerking blijft de standaard</small></div></div>
          {candidates.length > 0 ? <button disabled={busy !== null || !workspace?.reachable || !qualityReady} onClick={() => setSelected(new Set(candidates.slice(0, PILOT_BATCH_SIZE).flatMap((item) => item.mediaId == null ? [] : [item.mediaId])))} type="button">Selecteer volgende {PILOT_BATCH_SIZE}</button> : null}
        </div>
        {selectionLoading ? (
          <div className="tdarr-empty"><strong>Gekozen selectie controleren…</strong><p>De bibliotheekidentiteit en actuele kwaliteitsstatus worden veilig gekoppeld.</p></div>
        ) : candidates.length === 0 ? (
          <div className="tdarr-empty"><strong>Nog geen geschikte media</strong><p>Er staat niets handmatig klaar. Een codec-label alleen ontgrendelt nooit verwerking; bronkwaliteit moet eerst zijn beoordeeld.</p></div>
        ) : (
          <div className="tdarr-candidates">
            {candidates.map((item) => item.mediaId == null ? null : (
              <label key={item.mediaId}>
                <input checked={selected.has(item.mediaId)} disabled={busy !== null || !workspace?.reachable || !qualityReady} onChange={() => toggle(item.mediaId!)} type="checkbox" />
                <span><strong>{item.title}</strong><small>{item.sourceTier} · {formatCodec(item.codec)} · {item.resolution} · {item.hdrType}{item.policyReevaluation === "dynamic-hdr-to-hdr10" ? " · HDR10-herbeoordeling" : ""}</small><em>{item.path}</em></span>
              </label>
            ))}
          </div>
        )}
        <div className="tdarr-stage__action"><span>{formatCount(selected.size)} geselecteerd</span><button disabled={busy !== null || selected.size === 0 || !workspace?.reachable || !qualityReady} onClick={() => void createPreview()} type="button">{busy === "preview" ? "Paden controleren…" : "Controleer Tdarr-koppeling"}</button></div>
      </div>

      {preview ? (
        <div className="tdarr-stage tdarr-stage--confirm">
          <div className="tdarr-stage__heading"><div><span>2</span><div><strong>Controleer waar deze selectie terechtkomt</strong><small>Exacte Tdarr-doelen; batch {preview.batchId}</small></div></div></div>
          <div className="tdarr-preview">{preview.items.map((item) => <article key={item.id}><div><strong>{item.title}</strong><small>{formatCodec(item.codec)} bron</small></div><span aria-hidden="true">→</span><div><strong>{item.tdarrLibraryName ?? "Niet gekoppeld"}</strong><small>{item.tdarrPath ?? "Geen Tdarr-pad"}</small><em>{item.tdarrIndexed ? `Bekend in Tdarr · ${item.tdarrDecision ?? "wordt opnieuw aangeboden"}` : "Nieuw in Tdarr · wordt gescand en aangeboden"}</em></div></article>)}</div>
          <label className="tdarr-confirm"><input checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} type="checkbox" /><span><strong>Ik heb deze batch gecontroleerd</strong><small>Tdarr analyseert eerst kwaliteit en verwachte besparing. Alleen een verantwoorde AV1-uitkomst wordt gecodeerd en vervangen.</small></span></label>
          <div className="tdarr-stage__action"><button className="tdarr-primary" disabled={busy !== null || !confirmed} onClick={() => void submit()} type="button">{busy === "submit" ? "Verzenden…" : `Zet ${preview.items.length} in Tdarr`}</button></div>
        </div>
      ) : null}
    </section>
  );
}
