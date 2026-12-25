import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QualityCollectionList, QualityReasons, QualityShelf } from "../components/QualityCollectionList";
import { getCollectionGroups } from "../lib/qualityRegiePresentation";
import type { QualityCollection } from "../lib/types";

afterEach(cleanup);

const collection: QualityCollection = {
  id: "collection-1",
  kind: "movie",
  title: "The Example",
  subtitle: "Film",
  total: 1,
  sizeBytes: 1_000_000,
  hdr: 0,
  deepAnalyzed: 1,
  maxPriority: 50,
  averagePriority: 50,
  codecs: [],
  decisions: [],
  pilotItems: [{ id: "item-1", name: "The Example.mkv", codec: "hevc", hdrType: "SDR", sourceTier: "Blu-ray", sizeBytes: 1_000_000 }],
};

const season: QualityCollection = {
  ...collection,
  id: "collection-2",
  kind: "series-season",
  title: "The Show",
  subtitle: "Seizoen 2",
  total: 4,
  decisions: [{ code: "replace-source", label: "Bron vervangen", tone: "danger", count: 3 }, { code: "source-upgrade-optional", label: "Bronupgrade aanbevolen", tone: "warning", count: 1 }],
  pilotItems: [],
};

describe("QualityCollectionList", () => {
  it("explains why adding a title to a full pilot is disabled", () => {
    render(<QualityCollectionList groups={getCollectionGroups([collection], "all")} onOpen={vi.fn()} onAddPilot={vi.fn()} pilotFull={() => true} />);

    expect(screen.getByRole("button", { name: "Pilot vol (10/10)" })).toBeDisabled();
    expect(screen.getByText("Een pilot is beperkt tot 10 bestanden. Verwijder eerst een bestand om ruimte te maken.")).toBeInTheDocument();
  });

  it("adds a sample to the pilot without opening the title", () => {
    const onAddPilot = vi.fn();
    const onOpen = vi.fn();
    render(<QualityCollectionList groups={getCollectionGroups([collection], "all")} onOpen={onOpen} onAddPilot={onAddPilot} pilotFull={() => false} />);
    fireEvent.click(screen.getByRole("button", { name: "Voeg staal toe" }));
    expect(onAddPilot).toHaveBeenCalledWith(collection);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("shows one heading per urgency group with its count and meaning, and each title with its reason in words", () => {
    render(<QualityCollectionList groups={getCollectionGroups([collection, season], "all")} onOpen={vi.fn()} pilotFull={() => false} />);
    const table = screen.getByRole("table", { name: "Kwaliteit per titel" });
    expect(within(table).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Bronactie vereist", "Overige uitkomsten"]);
    const required = within(table).getByRole("heading", { name: "Bronactie vereist" }).closest("th")!;
    expect(required.querySelector(".ds-mark--danger")).not.toBeNull();
    expect(required.querySelector("p")).toHaveClass("ds-reveal-sec");
    expect(required).toHaveTextContent("1 titel · 4 bestanden");
    expect(required).toHaveTextContent("De scan blokkeert verwerking op basis van de getoonde bronreden; een risicoscore alleen bewijst geen afspeelfout.");
    const row = within(table).getByRole("button", { name: /The Show/ }).closest("tr")!;
    expect(row).toHaveTextContent("Seizoen 2");
    expect(row.querySelector(".kw-cell--end .kw-cell__text")).toHaveClass("ds-reveal-row");
    const toggle = within(required).getByRole("button", { name: "Bronactie vereist" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: /The Example/ })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: /The Example/ })).toBeInTheDocument();
    expect(row).toHaveTextContent("Bron vervangen · 3Bronupgrade aanbevolen · 1");
    expect(row).toHaveTextContent("4 bestanden");
    // Afwerking slice 3: the deep-measured count and the risk score are their own columns, not a sentence per row.
    expect(row).not.toHaveTextContent("diep gemeten");
    expect(row).not.toHaveTextContent("indicatief");
    const cell = (name: string) => row.querySelectorAll("td")[within(table).getAllByRole("columnheader").findIndex((header) => header.textContent === name)]!;
    expect(cell("Diep gemeten")).toHaveTextContent(/^1 van 4$/);
    expect(cell("Bronrisico")).toHaveTextContent(/^50\/100$/);
    expect(within(table).queryByRole("columnheader", { name: "Pilot" })).not.toBeInTheDocument();
  });

  it("says beside every title what has to happen, always visible and coloured by weight, also for a single decision", () => {
    const single = { ...collection, id: "collection-3", title: "Alien", total: 7, decisions: [{ code: "replace-source" as const, label: "Betere AV1-versie zoeken", tone: "danger" as const, count: 7 }] };
    render(<QualityCollectionList groups={getCollectionGroups([single, season], "all")} onOpen={vi.fn()} pilotFull={() => false} />);
    const table = screen.getByRole("table", { name: "Kwaliteit per titel" });
    const decisions = (name: RegExp) => within(table).getByRole("button", { name }).closest("tr")!.querySelector(".kw-next")!;
    expect(within(table).getByRole("columnheader", { name: "Te doen" })).toBeInTheDocument();
    // One decision: its label alone; the row already says how many files.
    expect(decisions(/Alien/)).toHaveTextContent(/^Betere AV1-versie zoeken$/);
    expect(decisions(/Alien/).querySelector(".ds-tag--danger")).not.toBeNull();
    // Mixed: the two largest, each with its count.
    expect([...decisions(/The Show/).querySelectorAll(".ds-tag")].map((tag) => tag.textContent)).toEqual(["Bron vervangen · 3", "Bronupgrade aanbevolen · 1"]);
    expect(decisions(/The Show/).querySelector(".ds-tag--warning")).not.toBeNull();
    // Nothing that names the next step is hidden behind hover, and the old column is gone.
    expect(decisions(/The Show/).closest(".ds-reveal-row")).toBeNull();
    expect(within(table).getByRole("button", { name: /The Show/ }).closest("tr")!.querySelector('[data-label="Bronrisico"]')).not.toHaveClass("ds-reveal-row");
    expect(within(table).queryByRole("columnheader", { name: "Besluit in de scan" })).toBeNull();
    // Its own class: .kw-decisions belongs to the open-decisions heading, whose span rule greyed these tags out.
    expect(decisions(/Alien/)).not.toHaveClass("kw-decisions");
    // The row's name carries the decision for a screen reader, though the tags stand outside its button.
    expect(within(table).getByRole("button", { name: /Alien/ })).toHaveAccessibleName(expect.stringContaining("te doen: Betere AV1-versie zoeken"));
  });

  it("filters on a decision when its tag is clicked, without opening the title", () => {
    const onOpen = vi.fn();
    const onFilterDecision = vi.fn();
    render(<QualityCollectionList groups={getCollectionGroups([season], "all")} onFilterDecision={onFilterDecision} onOpen={onOpen} pilotFull={() => false} />);
    // Its name is what it shows (label in name); what a click does is its description.
    const tag = screen.getByRole("button", { name: "Bronupgrade aanbevolen · 1" });
    expect(tag).toHaveAccessibleDescription("Alleen titels met deze beslissing");
    fireEvent.click(tag);
    expect(onFilterDecision).toHaveBeenCalledWith(expect.objectContaining({ code: "source-upgrade-optional", label: "Bronupgrade aanbevolen" }));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("counts a group heading over all titles and says how many are loaded when that is fewer", () => {
    render(<QualityCollectionList groups={getCollectionGroups([season], "all", { "source-required": { titles: 180, files: 1540 } })} onOpen={vi.fn()} pilotFull={() => false} />);
    const heading = screen.getByRole("heading", { name: "Bronactie vereist" }).closest("th")!;
    expect(heading).toHaveTextContent("180 titels · 1.540 bestanden · 1 geladen");
  });

  it("opens a title from its row and marks the chosen one", () => {
    const onOpen = vi.fn();
    render(<QualityCollectionList groups={getCollectionGroups([collection, season], "all")} onOpen={onOpen} pilotFull={() => false} selectedId="collection-2" />);
    expect(screen.getByRole("button", { name: /The Show/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /The Example/ })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: /The Example/ }));
    expect(onOpen).toHaveBeenCalledWith(collection);
  });

  it("says once above the rows what the risk score means and that no title was deep-measured, instead of in every row", () => {
    const unmeasured = [{ ...collection, deepAnalyzed: 0 }, { ...season, deepAnalyzed: 0 }];
    render(<QualityCollectionList groups={getCollectionGroups(unmeasured, "all")} onOpen={vi.fn()} pilotFull={() => false} />);
    expect(screen.getAllByText(/indicatief/)).toHaveLength(1);
    expect(screen.getByText(/Geen van deze titels is diep gemeten\./)).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Kwaliteit per titel" });
    expect(within(table).queryByRole("columnheader", { name: "Diep gemeten" })).not.toBeInTheDocument();
    expect(table).not.toHaveTextContent("diep gemeten");
    // Every risk score stays, right-aligned in its own column.
    expect(within(table).getByRole("columnheader", { name: "Bronrisico" })).toHaveClass("ds-rows__cell--end");
    expect(table).toHaveTextContent("50/100");
  });

  it("says that every file was deep-measured once when that holds for all titles", () => {
    render(<QualityCollectionList groups={getCollectionGroups([collection, { ...season, deepAnalyzed: 4 }], "all")} onOpen={vi.fn()} pilotFull={() => false} />);
    expect(screen.getByText(/Alle bestanden van deze titels zijn diep gemeten\./)).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Diep gemeten" })).not.toBeInTheDocument();
  });

  it("explains a full pilot once, not under every title, and ties each disabled button to that sentence", () => {
    const other = { ...collection, id: "collection-3", title: "Another" };
    render(<QualityCollectionList groups={getCollectionGroups([collection, other], "all")} onOpen={vi.fn()} onAddPilot={vi.fn()} pilotFull={() => true} />);
    const note = screen.getByText("Een pilot is beperkt tot 10 bestanden. Verwijder eerst een bestand om ruimte te maken.");
    expect(note.closest("table")).toBeNull();
    const buttons = screen.getAllByRole("button", { name: "Pilot vol (10/10)" });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toHaveAccessibleDescription(note.textContent!);
  });
});

describe("De plank op Kwaliteit", () => {
  const optional: QualityCollection = { ...collection, id: "collection-4", title: "Optional", total: 7, sizeBytes: 7_000_000_000, decisions: [{ code: "source-upgrade-optional", label: "Bronupgrade aanbevolen", tone: "warning", count: 7 }], pilotItems: [] };

  it("puts the titles of one reason on the shelf: title, total size and number of files on every spine", () => {
    const groups = getCollectionGroups([season, optional], "all");
    const onSelect = vi.fn();
    render(<QualityShelf group={groups[0]!} onSelect={onSelect} selectedId={null} />);
    const shelf = screen.getByRole("group", { name: /^Bronactie vereist/ });
    const spines = within(shelf).getAllByRole("button");
    expect(spines.map((spine) => spine.getAttribute("aria-label"))).toEqual(["The Show, 1 MB, Seizoen 2, 4 bestanden, te doen: Bron vervangen"]);
    expect(spines[0]).toHaveAttribute("aria-pressed", "false");
    // The caption names the reason and what it means, in words.
    expect(screen.getByText(/De scan blokkeert verwerking/)).toBeInTheDocument();
    fireEvent.click(spines[0]!);
    expect(onSelect).toHaveBeenCalledWith(season);
  });

  it("says under the shelf what its titles need together, each tag a filter", () => {
    const onFilterDecision = vi.fn();
    render(<QualityShelf group={getCollectionGroups([season], "all")[0]!} onFilterDecision={onFilterDecision} onSelect={vi.fn()} selectedId={null} />);
    const caption = document.querySelector(".kw-shelf__caption")!;
    expect([...caption.querySelectorAll(".ds-tag")].map((tag) => tag.textContent)).toEqual(["Bron vervangen · 3", "Bronupgrade aanbevolen · 1"]);
    fireEvent.click(within(caption as HTMLElement).getByRole("button", { name: "Bron vervangen · 3" }));
    expect(onFilterDecision).toHaveBeenCalledWith(expect.objectContaining({ code: "replace-source" }));
  });

  it("marks the chosen title and lets it go with Escape", () => {
    const onSelect = vi.fn();
    render(<QualityShelf group={getCollectionGroups([season], "all")[0]!} onSelect={onSelect} selectedId={season.id} />);
    const spine = screen.getByRole("button", { name: /^The Show/ });
    expect(spine).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(spine, { key: "Escape" });
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("keeps the shelf standing when nothing waits, with the reason in words", () => {
    render(<QualityShelf empty="Geen open beslissingen" group={null} onSelect={vi.fn()} selectedId={null} />);
    expect(screen.getByRole("group", { name: "Plank" })).toHaveTextContent("Geen open beslissingen");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers every reason as a button with its count, most urgent first, and says which one fills the shelf", () => {
    const proven: QualityCollection = { ...collection, id: "collection-5", title: "Proven", decisions: [{ code: "replace-source", label: "Bron vervangen", tone: "danger", count: 1 }], pilotItems: [] };
    const groups = getCollectionGroups([optional, season, proven], "all");
    const onChoose = vi.fn();
    render(<QualityReasons chosen="source-required" groups={groups} onChoose={onChoose} />);
    const reasons = screen.getByRole("region", { name: "Wat wacht op een oordeel" });
    const buttons = within(reasons).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Bronactie vereist2", "Aanbevolen verbetering1"]);
    expect(buttons[0]).toHaveAccessibleName("Bronactie vereist, 2 titels, 5 bestanden");
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
    expect(buttons[1]).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(buttons[1]!);
    expect(onChoose).toHaveBeenCalledWith("optional");
  });
});
