import { useCallback, useEffect, useRef, useState } from "react";
import { DISK_STATUS_WORDS } from "../lib/arrayStatus";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { countWords, formatDateTime, formatFreshness } from "../lib/formatters";
import { useVisiblePolling } from "../hooks/useVisiblePolling";
import { DialogDrawer } from "./DialogDrawer";
import { StatusChip } from "./ui";

type ReviewItem = { mediaId: number | null; failedRunId: string | null; title: string; tdarrPath: string;
  sourcePath: string | null; status: "eligible" | "requested" | "retained" | "converted" | "missing" | "no-video" | "stale-run" | "source-problem" | "blocked"; reason: string; recoveryStatus: string | null };
type ArrayGuard = { active: boolean; problems: Array<{ slot: number; disk: string; status: string }> };
type Review = { items: ReviewItem[]; total: number; checkedAt: string; arrayGuard?: ArrayGuard };
const outcomeLabels = { pending: "Wacht op toelating", dispatching: "Overdracht bezig", submitted: "In wachtrij", processing: "Bezig", verifying: "Verifiëren", completed: "Geverifieerd", retained: "Behouden", failed: "Actie nodig", indeterminate: "Overdracht controleren", superseded: "Bron gewijzigd", unknown: "Resultaat onbekend" };
type RecoveryOutcome = keyof typeof outcomeLabels;
type RetryState = { recoveries: Array<{ status: string }>; recoverySummary?: Record<string, number>; paused: boolean;
  receivedAt?: string;
  recoveryProgress?: { total: number; counts: Record<RecoveryOutcome, number>; checkedAt: string;
    items: Array<{ requestId: string; title: string; sourcePath: string; outcome: RecoveryOutcome }> } | null };
const labels = { eligible: "Opnieuw mogelijk", requested: "Al ingepland", retained: "Bewust behouden", converted: "Al omgezet", missing: "Bestand bestaat niet meer", "no-video": "Geen video", "stale-run": "Vastgelopen run", "source-problem": "Bronprobleem", blocked: "Controle nodig" };
// Entries whose outcome is final: Tdarr only still shows an old error for them.
const settleable = new Set<ReviewItem["status"]>(["converted", "retained", "missing", "no-video", "stale-run"]);

/** The live state of the separate recovery queue: read once and then polled while the page is visible. */
export type RecoveryStateHandle = { state: RetryState | null; stateError: boolean; reload: () => Promise<boolean> };

export function useRecoveryState(enabled = true): RecoveryStateHandle {
  const [state, setState] = useState<RetryState | null>(null);
  const [stateError, setStateError] = useState(false);
  const mounted = useRef(true);
  const polling = useRef(false);
  /** Resolves false when the status could not be read (shown as before); a skipped overlapping call counts as fine. */
  const loadState = useCallback(async (): Promise<boolean> => {
    if (polling.current) return true;
    polling.current = true;
    try {
      const response = await apiFetch("/api/operations/tdarr/quality-retries");
      if (!response.ok) throw new Error("Status onbekend");
      const next = await readApiJson<RetryState>(response, "Status onbekend");
      if (mounted.current) { setState({ ...next, receivedAt: new Date().toISOString() }); setStateError(false); }
      return true;
    } catch { if (mounted.current) setStateError(true); return false; }
    finally { polling.current = false; }
  }, []);
  useEffect(() => { mounted.current = true; if (enabled) void loadState(); return () => { mounted.current = false; }; }, [enabled, loadState]);
  // A failed read rethrows to the poll, so an unreachable backend is asked less often (up to once a minute).
  const pollState = useCallback(async () => { if (!(await loadState())) throw new Error("Status onbekend"); }, [loadState]);
  useVisiblePolling(pollState, { enabled, intervalMs: 15000, maxIntervalMs: 60000 });
  return { state, stateError, reload: loadState };
}

/** The all-time recovery cohort. Verwerking shows it under Beheer; the standalone panel keeps it below its counts. */
export function ProcessingRecoveryHistory({ recovery }: { recovery: RecoveryStateHandle }) {
  const { state, stateError } = recovery;
  if (!state?.recoveryProgress || stateError) return null;
  const progress = state.recoveryProgress;
  return <details className="processing-recovery-progress">
    <summary>Herstelgeschiedenis: {progress.total} opgeslagen aanvragen · gecontroleerd {formatDateTime(progress.checkedAt)}</summary>
    <p>Deze cohort omvat alle opgeslagen herstelaanvragen. In wachtrij betekent nog niet gestart; oude fouten tellen niet als nieuw resultaat. Elke aanvraag staat in precies één actuele fase.</p>
    <dl className="processing-recovery-counts">{Object.entries(outcomeLabels).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{progress.counts[key as RecoveryOutcome] ?? 0}</dd></div>)}</dl>
    {progress.total > 0 && <details><summary>Bekijk de {progress.items.length} recentste aanvragen</summary>
      <p>De totalen hierboven omvatten alle aanvragen. Bij een gewijzigde bron blijft het oude resultaat historische informatie.</p>
      <ul className="processing-recovery-files">{progress.items.map(item => <li key={item.requestId}><strong>{item.title}</strong><span>{outcomeLabels[item.outcome]}</span><small>{item.sourcePath}</small></li>)}</ul>
    </details>}
  </details>;
}

/**
 * Recovery of earlier attempts. Without a `recovery` handle it reads the queue itself; Verwerking passes its own
 * handle so the counts here and the history under Beheer come from one poll, and leaves the history out here.
 */
export function ProcessingRecovery({ onMutated, recovery, showHistory = true }: { onMutated?: () => void; recovery?: RecoveryStateHandle; showHistory?: boolean } = {}) {
  return recovery ? <RecoveryPanel onMutated={onMutated} recovery={recovery} showHistory={showHistory} /> : <SelfPollingRecovery onMutated={onMutated} showHistory={showHistory} />;
}

function SelfPollingRecovery({ onMutated, showHistory }: { onMutated?: () => void; showHistory: boolean }) {
  const recovery = useRecoveryState();
  return <RecoveryPanel onMutated={onMutated} recovery={recovery} showHistory={showHistory} />;
}

/** `onMutated` asks the signal to be read again once a schedule or a settle was confirmed for at least one file. */
function RecoveryPanel({ onMutated, recovery, showHistory }: { onMutated?: () => void; recovery: RecoveryStateHandle; showHistory: boolean }) {
  const { state, stateError, reload: loadState } = recovery;
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  // The last completed review, shown with its age only while a fresh one runs.
  const [previous, setPrevious] = useState<Review | null>(null);
  const inspection = useRef(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [settled, setSettled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const inspect = async () => {
    setOpen(true); setLoading(true); setError(null); setReview(null); setPrevious(null); setSubmitted(false); setSettled(false); setNotice(null); setPage(0); setFilter("all"); setSearch("");
    const current = ++inspection.current;
    // Best effort: without a previous review the drawer simply waits for the fresh one.
    void apiFetch("/api/operations/tdarr/recovery-review/last").then(async response => {
      if (!response.ok) return;
      const { review: last } = await readApiJson<{ review: Review | null }>(response, "Vorige beoordeling ontbreekt");
      if (mounted.current && inspection.current === current && last && Array.isArray(last.items) && Number.isFinite(Date.parse(last.checkedAt))) setPrevious(last);
    }).catch(() => undefined);
    try {
      const response = await apiFetch("/api/operations/tdarr/recovery-review");
      if (!response.ok) throw new Error(await readApiError(response, "Beoordelen is mislukt"));
      const next = await readApiJson<Review>(response, "Beoordelen is mislukt");
      if (mounted.current) setReview(next);
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "Beoordelen is mislukt"); }
    finally { if (mounted.current) setLoading(false); }
  };
  const eligible = review?.items.filter(item => item.status === "eligible") ?? [];
  const schedule = async () => {
    if (saving || submitted || !eligible.length) return;
    setSaving(true); setSubmitted(true); setError(null); setNotice(null);
    let confirmed = 0;
    try {
      for (let offset = 0; offset < eligible.length; offset += 100) {
        const items = eligible.slice(offset, offset + 100).map(({ mediaId, failedRunId }) => ({ mediaId, failedRunId }));
        const response = await apiFetch("/api/operations/tdarr/recover-failed", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "RETRY", items }),
        });
        if (!response.ok) throw new Error(await readApiError(response, "Inplannen is mislukt"));
        const result = await readApiJson<{ requests: unknown[] }>(response, "Bevestiging ontbreekt");
        if (result.requests.length !== items.length) throw new Error("Niet alle aanvragen zijn bevestigd");
        confirmed += items.length;
        if (mounted.current) setNotice(`${confirmed} van ${eligible.length} bestanden ingepland…`);
      }
      if (mounted.current) setNotice(`${countWords(confirmed, "bestand", "bestanden")} opnieuw ingepland. Ze worden geleidelijk opgepakt zodra de verwerkingsvoorwaarden voldaan zijn.`);
    } catch (cause) {
      if (mounted.current) setError(`${confirmed} aanvragen bevestigd. ${cause instanceof Error ? cause.message : "Inplannen is onderbroken"}. Beoordeel opnieuw om ook eventueel ontvangen aanvragen te herkennen.`);
    } finally {
      if (mounted.current) { setSaving(false); void loadState(); }
      if (confirmed > 0) onMutated?.();
    }
  };
  const finished = review?.items.filter(item => settleable.has(item.status)) ?? [];
  const settle = async () => {
    if (saving || settled || !finished.length) return;
    setSaving(true); setSettled(true); setError(null); setNotice(null);
    let done = 0;
    try {
      for (let offset = 0; offset < finished.length; offset += 100) {
        const items = finished.slice(offset, offset + 100).map(({ tdarrPath }) => ({ tdarrPath }));
        const response = await apiFetch("/api/operations/tdarr/settle-errors", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "SETTLE", items }),
        });
        if (!response.ok) throw new Error(await readApiError(response, "Afsluiten in Tdarr is mislukt"));
        const result = await readApiJson<{ settled: number }>(response, "Bevestiging ontbreekt");
        done += result.settled;
        if (mounted.current) setNotice(`${done} van ${finished.length} meldingen in Tdarr afgesloten…`);
      }
      if (mounted.current) setNotice(`${done} van ${finished.length} meldingen in Tdarr afgesloten. Beoordeel opnieuw om de rest te zien.`);
    } catch (cause) {
      if (mounted.current) setError(`${done} meldingen afgesloten. ${cause instanceof Error ? cause.message : "Afsluiten is onderbroken"}. Beoordeel opnieuw.`);
    } finally {
      if (mounted.current) setSaving(false);
      if (done > 0) onMutated?.();
    }
  };
  const close = useCallback(() => { if (!saving) setOpen(false); }, [saving]);
  const filtered = review?.items.filter(item => (filter === "all" || item.status === filter)
    && `${item.title} ${item.tdarrPath}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? [];
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / 20) - 1));
  const count = (status: string) => state?.recoverySummary ? state.recoverySummary[status] ?? 0 : state?.recoveries.filter(x => x.status === status).length ?? 0;
  const pending = count("pending");
  const active = count("dispatching") + count("submitted");
  const uncertain = count("indeterminate");
  return <section className="processing-recovery" aria-label="Herstel van eerdere verwerkingspogingen">
    <div className="processing-recovery__current">
      <h3>Herstel van eerdere pogingen</h3>
      <p>Deze tellingen volgen alleen de aparte herstelwachtrij.</p>
      <small>{stateError ? "Actuele herstelwachtrij tijdelijk onbekend" : state ? `Actuele herstelwachtrij ontvangen ${formatDateTime(state.receivedAt)}: ${pending} wachten op toelating · platformoverdrachten ${active}${uncertain ? ` · onzekere overdrachten ${uncertain}` : ""}` : "Actuele herstelwachtrij laden…"}</small>
      {state?.paused && <small>Nieuwe herstelpogingen wachten op ingeschakelde verwerking en een open tijdvenster. Bestaande aanvragen blijven bewaard.</small>}
    </div>
    <button type="button" ref={triggerRef} onClick={() => void inspect()} disabled={loading || saving}>Fouten opnieuw beoordelen</button>
    {showHistory ? <ProcessingRecoveryHistory recovery={recovery} /> : null}
    {!open && notice && <p role="status">{notice}</p>}
    <DialogDrawer id="processing-recovery-review" labelledBy="processing-recovery-title" open={open} onClose={close} returnFocusRef={triggerRef}>
      <header><div><p className="panel__meta">Herstelwachtrij</p><h3 id="processing-recovery-title">Fouten opnieuw beoordelen</h3></div><button type="button" data-dialog-initial-focus disabled={saving} onClick={close}>Sluiten</button></header>
      <div className="processing-recovery-review">
        {loading && <p role="status">Volledige Tdarr-foutwachtrij beoordelen…</p>}
        {loading && previous && <PreviousReview review={previous} />}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {!loading && review && <>
          {review.arrayGuard?.active && <ArrayGuardNotice guard={review.arrayGuard} />}
          <p><strong>{review.total} bestanden</strong> op error/cancelled bij deze beoordeling. Oude foutmeldingen blijven als geschiedenis bewaard.</p>
          {review.total === 0 ? <p>Geen bestanden op error/cancelled in Tdarr.</p> : <>
            <dl className="processing-recovery-counts">{Object.entries(labels).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{review.items.filter(x => x.status === key).length}</dd></div>)}</dl>
            <p>Alleen goedgekeurde actuele bronnen krijgen een nieuwe kwaliteitsanalyse. Al ingeplande taken, bewust behouden originelen en onzekere overdrachten worden niet opnieuw aangeboden.</p>
            {!submitted && eligible.length > 0 && <button className="processing-recovery-primary" type="button" onClick={() => void schedule()}>{eligible.length} bestanden opnieuw inplannen</button>}
            {!eligible.length && <p>Er zijn nu geen bestanden die veilig opnieuw kunnen worden ingepland. De redenen staan hieronder.</p>}
            {finished.length > 0 && <>
              <p>{finished.length} meldingen hebben al een eindoordeel of zitten vast: al omgezet naar AV1, bewust behouden, zonder video, bestand bestaat niet meer, of een kwaliteitsrun die nooit afrondde. Afsluiten zet ze in Tdarr op geslaagd of niet nodig, haalt de verouderde vermelding uit Tdarr, of sluit de vastgelopen run zodat een nieuwe poging mogelijk is. Er wordt geen media gewijzigd of verwijderd. Bronproblemen staan apart onder Problemen.</p>
              {!settled && <button type="button" onClick={() => void settle()}>{finished.length} meldingen in Tdarr afsluiten</button>}
            </>}
            <div className="processing-task-controls"><label><span>Zoek bestand</span><input type="search" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
              <label><span>Beoordeling</span><select value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}><option value="all">Alle bestanden</option>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label></div>
            <p>{filtered.length ? currentPage * 20 + 1 : 0}–{Math.min((currentPage + 1) * 20, filtered.length)} van {filtered.length} bestanden</p>
            <ul className="processing-recovery-files">{filtered.slice(currentPage * 20, (currentPage + 1) * 20).map(item => <li key={item.tdarrPath}><strong>{item.title}</strong><span>{labels[item.status]}</span><small>{item.tdarrPath.split("/").at(-1)}</small><p>{item.reason}</p></li>)}</ul>
            {filtered.length > 20 && <footer className="processing-task-pager"><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Vorige bestanden</button><span>Pagina {currentPage + 1} van {Math.ceil(filtered.length / 20)}</span><button type="button" disabled={(currentPage + 1) * 20 >= filtered.length} onClick={() => setPage(currentPage + 1)}>Volgende bestanden</button></footer>}
          </>}
        </>}
        {!loading && !saving && <button type="button" onClick={() => void inspect()}>Opnieuw beoordelen</button>}
      </div>
    </DialogDrawer>
  </section>;
}

/** Read-only: the last completed review and how old it is. Actions wait for the fresh review. */
function PreviousReview({ review }: { review: Review }) {
  const freshness = formatFreshness(review.checkedAt);
  return <section className="processing-recovery-previous" aria-label="Vorige beoordeling">
    <p>Vorige beoordeling, <time dateTime={review.checkedAt} title={freshness.title}>{freshness.label.toLocaleLowerCase("nl-BE")}</time>: <strong>{review.total} bestanden</strong>. Ter informatie; inplannen en afsluiten kan pas met de nieuwe beoordeling.</p>
    <dl className="processing-recovery-counts">{Object.entries(labels).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{review.items.filter(x => x.status === key).length}</dd></div>)}</dl>
  </section>;
}


/** While a data disk is down, files on it look gone: the review then never calls them missing. */
function ArrayGuardNotice({ guard }: { guard: ArrayGuard }) {
  const disks = guard.problems.map(problem => `${problem.disk} ${problem.status === "DISK_NP_MISSING" ? "" : "is "}${DISK_STATUS_WORDS[problem.status] ?? "niet in orde"}`);
  return <p className="processing-recovery-guard"><StatusChip label="Array niet volledig" tone="warning" /> {disks.length ? `${disks.join(", ")}.` : "De array is niet gestart."} Ontbrekende bestanden worden niet als ontbrekend gemeld tot alle schijven weer in orde zijn.</p>;
}
