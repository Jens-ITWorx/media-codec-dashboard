import { useState } from "react";

import { apiFetch, readApiJson } from "../lib/auth";
import { formatCount, formatDateTime } from "../lib/formatters";
import { VerifiedCompletionAction } from "./VerifiedCompletionAction";

type Candidate = { id: number; title: string; secondaryTitle: string | null; sourcePath: string; submittedAt: string; lastCheckedAt: string | null;
  reporterRunId: string; route: "import" | "same-path-sync" };
type CandidateList = { scanned: number; candidates: Candidate[] };

// Read-only overview of failed handoffs with exact completion proof for the
// same attempt. The scan runs only on request (it re-checks every row) and
// each row keeps its own preview and explicit confirmation.
export function VerifiedCompletionCandidates() {
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<CandidateList | null>(null);
  const [done, setDone] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  async function scan() {
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch("/api/operations/tdarr/queue/verified-completion-candidates");
      const payload = await readApiJson<CandidateList & { error?: string }>(response, "De controle gaf geen bruikbaar antwoord");
      if (!response.ok) throw new Error(payload.error ?? "De controle is mislukt.");
      setList(payload);
      setDone(new Set());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "De controle is mislukt.");
    } finally {
      setBusy(false);
    }
  }

  const open = list?.candidates.filter((candidate) => !done.has(candidate.id)) ?? [];
  return (
    <section aria-labelledby="verified-completion-heading" className="verified-candidates">
      <header>
        <div>
          <h3 id="verified-completion-heading">Mislukt gemeld, maar bewezen geslaagd</h3>
          <p>Overdrachten die Tdarr als mislukt afsloot terwijl het kwaliteitsrapport van dezelfde poging de vervanging bewijst, bijvoorbeeld na een mislukte notificatie. Je rondt elke overdracht afzonderlijk af; kwaliteitsbewijs, media en Tdarr blijven ongewijzigd.</p>
        </div>
        <button disabled={busy} onClick={() => void scan()} type="button">{busy ? "Controleren…" : list ? "Opnieuw controleren" : "Zoek afrondbare overdrachten"}</button>
      </header>
      {error ? <p role="alert">{error}</p> : null}
      {list ? (
        list.candidates.length === 0 ? (
          <p role="status">Geen afrondbare overdrachten gevonden ({formatCount(list.scanned)} mislukte overdrachten met AV1 in de bibliotheek gecontroleerd).</p>
        ) : (
          <>
            <p role="status">{formatCount(open.length)} van {formatCount(list.candidates.length)} nog af te ronden · {formatCount(list.scanned)} gecontroleerd</p>
            <ul>
              {list.candidates.map((candidate) => (
                <li key={candidate.id}>
                  <div>
                    <strong>{candidate.title}{candidate.secondaryTitle ? ` · ${candidate.secondaryTitle}` : ""}</strong>
                    <small>Overdracht #{candidate.id} · aangeboden {formatDateTime(candidate.submittedAt)} · mislukt gemeld {formatDateTime(candidate.lastCheckedAt)}</small>
                  </div>
                  <VerifiedCompletionAction onApplied={() => setDone((current) => new Set(current).add(candidate.id))} queueItemId={candidate.id} />
                </li>
              ))}
            </ul>
          </>
        )
      ) : null}
    </section>
  );
}
