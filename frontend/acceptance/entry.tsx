import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MediaDetail } from "../src/components/MediaDetail";
import { ProcessingQueuePanel } from "../src/components/ProcessingQueuePanel";
import type { FixtureName } from "./fixtures";
import { groupsByFixture, mediaFixture, statusUnknownByFixture, tdarrFixture, workersByFixture } from "./fixtures";
import "@fontsource/ibm-plex-sans-condensed/latin-400.css";
import "@fontsource/ibm-plex-sans-condensed/latin-500.css";
import "@fontsource/ibm-plex-sans-condensed/latin-600.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-600.css";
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
  </main>;
}

createRoot(document.getElementById("root")!).render(<AcceptanceHarness />);
