import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QualityCollectionList } from "../components/QualityCollectionList";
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
    expect(required).toHaveTextContent("1 titel · 4 bestanden");
    expect(required).toHaveTextContent("De scan blokkeert verwerking op basis van de getoonde bronreden; een risicoscore alleen bewijst geen afspeelfout.");
    const row = within(table).getByRole("button", { name: /The Show/ }).closest("tr")!;
    expect(row).toHaveTextContent("Seizoen 2");
    expect(row).toHaveTextContent("Bron vervangen (3) · Bronupgrade aanbevolen (1)");
    expect(row).toHaveTextContent("4 bestanden");
    // Afwerking slice 3: the deep-measured count and the risk score are their own columns, not a sentence per row.
    expect(row).not.toHaveTextContent("diep gemeten");
    expect(row).not.toHaveTextContent("indicatief");
    const cell = (name: string) => row.querySelectorAll("td")[within(table).getAllByRole("columnheader").findIndex((header) => header.textContent === name)]!;
    expect(cell("Diep gemeten")).toHaveTextContent(/^1 van 4$/);
    expect(cell("Bronrisico")).toHaveTextContent(/^50\/100$/);
    expect(within(table).queryByRole("columnheader", { name: "Pilot" })).not.toBeInTheDocument();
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
