import { useRef, useState, type KeyboardEvent } from "react";

import { useCandidates, type CandidatePreview } from "../hooks/useCandidates";
import { formatBytes, formatCodec } from "../lib/formatters";
import { SectionHeader, Shelf, type ShelfItem } from "./ui";
import "./ProcessingCandidatePreview.css";

type Candidate = CandidatePreview["items"][number];

const titleOf = (item: Candidate): string => item.secondaryTitle ? `${item.title} · ${item.secondaryTitle}` : item.title;
const sourceOf = (item: Candidate): string => [item.sizeBytes == null ? "grootte onbekend" : formatBytes(item.sizeBytes), formatCodec(item.codec), item.sourceTier].filter(Boolean).join(" · ");

/**
 * Volgende (De plank): the candidates on a shelf, every spine as wide as its file, in the order of the selection; the
 * rank is in each label. There is no estimate of their new size, so none is shown. A chosen spine fills the block
 * under the shelf; Escape returns to it.
 */
export function ProcessingCandidatePreview() {
  const { data, error, loading, refresh, stale } = useCandidates(true);
  const [chosen, setChosen] = useState<string | null>(null);
  const shelfRef = useRef<HTMLDivElement>(null);
  const items = data?.items ?? [];
  const spines: ShelfItem[] = items.map((item) => ({ key: String(item.mediaId), title: titleOf(item), detail: `rang ${item.rank}`, bytes: item.sizeBytes, posterUrl: null }));
  const picked = items.find((item) => String(item.mediaId) === chosen) ?? null;
  const close = () => {
    const spine = shelfRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    setChosen(null);
    spine?.focus();
  };
  const escape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") close();
  };

  return <section className="processing-candidate-preview" aria-labelledby="candidate-preview-title" aria-busy={loading}>
    <SectionHeader
      actions={<button className="ds-button" type="button" disabled={loading} onClick={refresh}>{loading ? "Controleren…" : "Opnieuw controleren"}</button>}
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
          {data.items.length === 0 ? <p>Er staan nu geen actuele kandidaten klaar voor de automatische voorcontrole.</p> : <>
            <div className="candidate-shelf" ref={shelfRef}>
              <Shelf items={spines} label="Volgende kandidaten op grootte" onSelect={setChosen} selectedKey={picked ? chosen : null} size="library" />
            </div>
            {picked ? <section aria-label={titleOf(picked)} className="candidate-pick" onKeyDown={escape}>
              <p className="candidate-pick__title">{titleOf(picked)}</p>
              <p>Rang {picked.rank} in de automatische selectie</p>
              <dl>
                <div><dt>Bron</dt><dd>{sourceOf(picked)}</dd></div>
                <div><dt>Waarom</dt><dd>{picked.reason}</dd></div>
              </dl>
              <button className="ds-button" onClick={close} type="button">Sluiten</button>
            </section> : null}
            <ol>
              {data.items.map(item => <li key={item.mediaId}>
                <span className="candidate-preview-rank" aria-label={`Rang ${item.rank}`}>{item.rank}</span>
                <div><strong>{item.title}{item.secondaryTitle ? ` · ${item.secondaryTitle}` : ""}</strong><span>{formatCodec(item.codec)} · {item.sourceTier} · {item.sizeBytes == null ? "Omvang onbekend" : formatBytes(item.sizeBytes)}</span>
                  <details><summary>Waarom deze prioriteit?</summary><p>{item.reason}</p></details></div>
              </li>)}
            </ol>
          </>}
          <p className="candidate-preview-context">Gecontroleerd om {new Date(data.checkedAt).toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" })}. Dit overzicht start geen taken.</p>
        </>}
  </section>;
}
