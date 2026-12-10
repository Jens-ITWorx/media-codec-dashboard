import { useEffect, useState } from "react";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { formatCount, formatDateTime } from "../lib/formatters";

type FollowupPage = {
  items: Array<{
    id: number; title: string; requestedAt: string; baselinePath: string;
    followup: { state: string; label: string; reason: string; checkedAt: string | null; reportItemId: string | null };
  }>;
  page: { offset: number; limit: number; total: number; hasMore: boolean };
};

function evidenceAge(value: string | null, now = Date.now()): string {
  if (!value) return "onbekend";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "onbekend";
  const days = Math.max(0, Math.floor((now - timestamp) / 86_400_000));
  return days === 0 ? "vandaag" : days === 1 ? "1 dag geleden" : `${formatCount(days)} dagen geleden`;
}

export function QualitySourceUpgradeFollowups({ onSelect }: { onSelect: (id: string) => void }) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; data: FollowupPage } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const key = `${offset}:${refresh}`;
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(`/api/platform/quality/source-upgrades?limit=25&offset=${offset}`, { signal: controller.signal })
      .then(async response => {
        if(!response.ok) throw new Error(await readApiError(response,"Bronopvolging kon niet worden geladen"));
        const data=await readApiJson<FollowupPage>(response,"Bronopvolging kon niet worden geladen");
        if(!Array.isArray(data.items) || !data.page || !Number.isFinite(data.page.total)) throw new Error("Bronopvolging bevat geen geldige resultatenpagina.");
        return data;
      })
      .then((data) => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch((error: unknown) => { if (!controller.signal.aborted) setFailure({ key, message: error instanceof Error ? error.message : "Bronopvolging kon niet worden geladen" }); });
    return () => controller.abort();
  }, [key, offset]);
  const data = result?.key === key ? result.data : null;
  const error = failure?.key === key ? failure.message : null;
  return <section className="quality-source-followups" aria-label="Opvolging van alle bronvervangingen">
    <p>Alle opgeslagen bronzoekopdrachten blijven hier zichtbaar, ook wanneer een nieuwe versie uit de vervanglijst verdwijnt. Opgelost vereist een nieuwe bronidentiteit, passende hercontrole én een actuele fysieke fingerprint. De tijden tonen hoe oud de aanvraag en hercontrole zijn; ontbrekende hercontrole blijft onbekend.</p>
    <button className="processing-manage-button" type="button" onClick={() => setRefresh((value) => value + 1)}>Opvolging vernieuwen</button>
    {error ? <p role="alert">{error}</p> : !data ? <p role="status">Bronvervangingen controleren…</p> : null}
    {data?.items.length === 0 ? <p>Nog geen bronvervangingen aangevraagd. Dit overzicht start zelf geen zoekopdrachten.</p> : null}
    {data?.items.map((item) => <article key={item.id} className={`quality-source-followups__item is-${item.followup.state}`}>
      <header><strong>{item.title}</strong><span>{item.followup.label}</span></header>
      <p>{item.followup.reason}</p><small>Aanvraag {formatDateTime(item.requestedAt)} · {evidenceAge(item.requestedAt)} · hercontrole {formatDateTime(item.followup.checkedAt)} · {evidenceAge(item.followup.checkedAt)}</small>
      <details><summary>Oorspronkelijke bron</summary><p>{item.baselinePath}</p></details>
      {item.followup.reportItemId ? <button type="button" onClick={() => onSelect(item.followup.reportItemId!)}>Open hercontrole</button> : null}
    </article>)}
    <footer className="quality-pagination"><button type="button" disabled={offset === 0 || !data} onClick={() => setOffset((value) => Math.max(0, value - 25))}>Vorige opvolgpagina</button><span>{data ? `${data.items.length > 0 ? offset + 1 : 0}–${offset + data.items.length} van ${formatCount(data.page.total)} aanvragen` : "Selectie laden…"}</span><button type="button" disabled={!data?.page.hasMore} onClick={() => setOffset((value) => value + 25)}>Volgende opvolgpagina</button></footer>
  </section>;
}
