import { useState } from "react";
import { createRoot } from "react-dom/client";
import { LibraryShelves } from "../src/components/LibraryShelves";
import { LyingSpine } from "../src/components/LyingSpine";
import { MediaDetail } from "../src/components/MediaDetail";
import { ProcessingQueuePanel } from "../src/components/ProcessingQueuePanel";
import { Shelf } from "../src/components/ui";
import { OwnBlocker } from "../src/components/ui/BlockerLine";
import "../src/components/LibraryWorkspaceRegie.css";
import "../src/components/OverviewWorkspace.css";
import "../src/components/ProcessingWorkspaceRegie.css";
import type { FixtureName, ShelfFixtureState } from "./fixtures";
import { groupsByFixture, mediaFixture, shelfFixtures, shelfStates, statusUnknownByFixture, tdarrFixture, workersByFixture } from "./fixtures";
import "@fontsource-variable/archivo/wdth.css";
import "../src/design/tokens.css";
import "../src/global.css";
import "../src/clarity.css";
import "../src/components/GenericPartsRegie.css";
import "../src/components/SharedPartsRegie.css";
import "../src/components/MediaDetailRegie.css";
import "../src/components/ProcessingPartsRegie.css";
import "../src/components/QualityPartsRegie.css";
import "../src/components/OverviewPartsRegie.css";
import "../src/components/StatisticsPartsRegie.css";
import "../src/components/CrossPartsRegie.css";

const options: Array<{ name: FixtureName; label: string }> = [
  { name: "healthy", label: "Healthy" }, { name: "stale", label: "Stale" }, { name: "blocked", label: "Blocked" },
  { name: "empty", label: "Empty" }, { name: "longtitle", label: "Long title" }, { name: "no-art", label: "No artwork" },
  { name: "permissionerror", label: "Permission error" },
];

/** The shelves of every screen (De plank) in one state: Overzicht, Bibliotheek, a series, Kwaliteit and Verwerking. */
function ShelfHarness() {
  const [state, setState] = useState<ShelfFixtureState>("running");
  const [film, setFilm] = useState<number | null>(null);
  const fixture = shelfFixtures[state];
  const blocker = <OwnBlocker block={fixture.blocker} classes={{ root: "ov-lead", title: "ov-lead__title ov-lead__title--blocked", detail: "ov-lead__text", stale: "ov-lead__stale" }} stale={fixture.stale} />;
  const failed = fixture.error ? <p role="alert">{fixture.error}</p> : null;
  const { running } = fixture.overview;
  return <section aria-label="De plank" style={{ display: "grid", gap: 24 }}>
    <nav aria-label="Toestand van de planken" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {shelfStates.map(({ name, label }) => <button aria-pressed={state === name} key={name} onClick={() => setState(name)} type="button">{label}</button>)}
    </nav>
    <section aria-label="Overzicht">
      <h2>Overzicht</h2>
      {blocker}
      {failed ?? <Shelf
        between={{ at: fixture.overview.finished.length, node: <span>{running ? `Nu: ${running.title}` : "Er loopt nu niets"}</span> }}
        empty="Nog niets omgezet en niets in de wachtrij."
        items={[...fixture.overview.finished, ...fixture.overview.next]}
        label="Klaar, nu en hierna"
        shrink
        stale={fixture.stale ?? undefined}
      />}
    </section>
    <section aria-label="Bibliotheek">
      <h2>Bibliotheek · {fixture.films.length} films</h2>
      {failed ?? (fixture.films.length ? <LibraryShelves items={fixture.films} onSelect={(item) => setFilm(item?.id ?? null)} selectedId={film} /> : <p>Geen films gevonden.</p>)}
    </section>
    <section aria-label="Serie">
      <h2>Serie</h2>
      {failed ?? (fixture.seasons.length ? fixture.seasons.map((season) => <Shelf items={season.episodes} key={season.label} label={season.label} size="season" />) : <p>Geen afleveringen.</p>)}
    </section>
    <section aria-label="Kwaliteit">
      <h2>Kwaliteit</h2>
      {failed ?? <Shelf empty="Geen open beslissingen." items={fixture.quality.items} label={fixture.quality.label} />}
    </section>
    <section aria-label="Verwerking">
      <h2>Verwerking</h2>
      {blocker}
      {failed ?? <LyingSpine idle={fixture.processing.idle} task={fixture.processing.running} />}
    </section>
  </section>;
}

function AcceptanceHarness() {
  const [fixture, setFixture] = useState<FixtureName>("healthy");
  const unknown = statusUnknownByFixture[fixture];
  const media = fixture === "permissionerror" ? { ...mediaFixture, id: 403 } : mediaFixture;
  return <main className="dashboard app-shell" style={{ maxWidth: 1200, margin: "0 auto" }}>
    <header className="command-band"><p className="panel__meta">Development only · vaste lokale fixtures</p><h1>Frontend acceptance harness</h1><p>Gebruikt echte queue- en detailcomponenten met vaste data. Alleen artwork en lege ledgergeschiedenis lopen via de lokale, GET-only fixtureserver.</p></header>
    <nav aria-label="Acceptance fixtures" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {options.map(({ name, label }) => <button aria-pressed={fixture === name} key={name} onClick={() => setFixture(name)} type="button">{label}</button>)}
    </nav>
    {fixture === "blocked" ? <p role="status">Gesimuleerd wachtrijbeeld met een bevestigde queued taak. Dit controleert de visuele queueweergave, niet de volledige admission- of automatiseringsgate.</p> : null}
    {fixture === "stale" ? <p role="status">Gesimuleerde verouderde momentopname: Tdarr is onbereikbaar; de actuele taakstatus en actieve aantallen zijn onbekend.</p> : null}
    {fixture === "permissionerror" ? <p role="status">Open bij Mediadetails het tabblad Geschiedenis: de lokale ledgerfixture geeft daar bewust HTTP 403 terug.</p> : null}
    <ProcessingQueuePanel data={null} groups={groupsByFixture[fixture]} statusUnknown={unknown} tdarr={tdarrFixture[fixture]} workers={workersByFixture[fixture]} />
    <MediaDetail item={media} />
    <ShelfHarness />
  </main>;
}

createRoot(document.getElementById("root")!).render(<AcceptanceHarness />);
