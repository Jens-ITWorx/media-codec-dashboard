import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LedgerWorkspace } from "../components/LedgerWorkspace";
import { getRouteFromPathname, ROUTE_PATHS } from "../lib/navigation";
import type { LedgerFilters, LedgerPayload } from "../lib/types";
import { ledgerPeriodRange } from "../lib/ledgerPeriod";

const payload: LedgerPayload = {
  items: [
    { mediaId: 1, title: "Converted Film", secondaryTitle: "S03E05", path: "/movies/a.mkv", currentCodec: "av1", sizeBytes: 1000, origin: "converted", outcome: "converted", sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 4000, outputSizeBytes: 1000, savingPercent: 75, completedAt: "2026-08-30T09:00:00.000Z", reason: "Door dit platform omgezet naar AV1." },
    { mediaId: 2, title: "Native Film", secondaryTitle: null, path: "/movies/b.mkv", currentCodec: "av1", sizeBytes: 1000, origin: "native-av1", outcome: "not-submitted", sourceCodec: null, outputCodec: null, sourceSizeBytes: null, outputSizeBytes: null, savingPercent: null, completedAt: null, reason: "Was al AV1 bij binnenkomst; nooit door dit platform omgezet." },
  ],
  page: { limit: 50, offset: 0, returned: 2, total: 2, hasMore: false },
};

// Renders accumulate across tests in this project, so each case starts clean.
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("ledger workspace", () => {
  it("exposes previous and next pages without appending records", () => {
    const previous = vi.fn(), next = vi.fn();
    render(<LedgerWorkspace data={{ ...payload, page: { ...payload.page, offset: 50, total: 125, hasMore: true } }} pageIndex={1} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onPreviousPage={previous} onNextPage={next} />);
    expect(screen.getByText("51–52 van 125 bestanden")).toBeInTheDocument();
    expect(screen.getByText("Pagina 2 van 3 · maximaal 50 bestanden")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Vorige pagina" }));
    fireEvent.click(screen.getByRole("button", { name: "Volgende pagina" }));
    expect(previous).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
  });
  it("changes inclusive local date periods without dropping other filters", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{ outcome: "converted" }} onFiltersChange={change} onNextPage={() => undefined} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Periode" }), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Tot en met"), { target: { value: "2026-10-11" } });
    expect(change).toHaveBeenCalledWith({ outcome: "converted", completedBefore: new Date(2026, 9, 12).toISOString() });
  });
  it("offers quiet defaults and presets that preserve search, sort and codec filters", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 20, 12));
    const change = vi.fn();
    const filters: LedgerFilters = { outcome: "converted", search: "Film", sort: "saving", direction: "desc", origin: "converted", sourceCodec: "h264", currentCodec: "av1" };
    const props = { data: payload, error: null, loading: false, onFiltersChange: change, onNextPage: () => undefined };
    const { rerender } = render(<LedgerWorkspace {...props} filters={filters} />);
    expect(screen.getByRole("combobox", { name: "Periode" })).toHaveValue("all");
    expect(screen.queryByLabelText("Afgerond vanaf")).not.toBeInTheDocument();
    for (const period of ["today", "7-days", "30-days"] as const) {
      fireEvent.change(screen.getByRole("combobox", { name: "Periode" }), { target: { value: period } });
      const next = { ...filters, ...ledgerPeriodRange(period) };
      expect(change).toHaveBeenLastCalledWith(next);
      rerender(<LedgerWorkspace {...props} filters={next} />);
      expect(screen.getByRole("combobox", { name: "Periode" })).toHaveValue(period);
      const csv = new URL(screen.getByRole("link", { name: "Gefilterde resultaten exporteren" }).getAttribute("href")!, "http://localhost");
      expect(csv.searchParams.get("completedFrom")).toBe(next.completedFrom);
      expect(csv.searchParams.get("completedBefore")).toBe(next.completedBefore);
      expect(csv.searchParams.get("search")).toBe("Film");
      expect(csv.searchParams.get("sort")).toBe("saving");
    }
    fireEvent.change(screen.getByRole("combobox", { name: "Periode" }), { target: { value: "all" } });
    expect(change).toHaveBeenLastCalledWith({ ...filters, completedFrom: undefined, completedBefore: undefined });
  });
  it("shows external custom ranges and clears them without losing the quiet default", () => {
    const change = vi.fn();
    const props = { data: payload, error: null, loading: false, onFiltersChange: change, onNextPage: () => undefined };
    const range = { completedFrom: new Date(2026, 7, 1).toISOString(), completedBefore: new Date(2026, 7, 13).toISOString() };
    const { rerender } = render(<LedgerWorkspace {...props} filters={range} />);
    expect(screen.getByRole("combobox", { name: "Periode" })).toHaveValue("custom");
    expect(screen.getByLabelText("Afgerond vanaf")).toHaveValue("2026-08-01");
    expect(screen.getByLabelText("Tot en met")).toHaveValue("2026-08-12");
    expect(change).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Afgerond vanaf"), { target: { value: "" } });
    expect(change).toHaveBeenLastCalledWith({ ...range, completedFrom: undefined });
    rerender(<LedgerWorkspace {...props} filters={{ completedBefore: range.completedBefore }} />);
    expect(screen.getByLabelText("Afgerond vanaf")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    expect(change).toHaveBeenLastCalledWith({});
    rerender(<LedgerWorkspace {...props} filters={{}} />);
    expect(screen.getByRole("combobox", { name: "Periode" })).toHaveValue("all");
    expect(screen.queryByLabelText("Tot en met")).not.toBeInTheDocument();
  });
  it("keeps precise external instants visible and unchanged until an explicit edit", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{ completedFrom: new Date(2026, 7, 1, 12, 30).toISOString() }} onFiltersChange={change} onNextPage={() => undefined} />);
    expect(screen.getByText(/Exacte bestaande grenzen behouden/)).toBeInTheDocument();
    expect(screen.getByLabelText("Afgerond vanaf")).toHaveAccessibleDescription(/lokale tijdzone/);
    expect(change).not.toHaveBeenCalled();
  });
  it("resets an empty custom-date editor when all filters are cleared", () => {
    const props = { data: payload, error: null, loading: false, onFiltersChange: vi.fn(), onNextPage: () => undefined };
    const { rerender } = render(<LedgerWorkspace {...props} filters={{ search: "Film" }} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Periode" }), { target: { value: "custom" } });
    expect(screen.getByLabelText("Afgerond vanaf")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    rerender(<LedgerWorkspace {...props} filters={{}} />);
    expect(screen.getByRole("combobox", { name: "Periode" })).toHaveValue("all");
    expect(screen.queryByLabelText("Afgerond vanaf")).not.toBeInTheDocument();
  });
  it("requests global sorting while preserving active filters", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{ outcome: "converted" }} onFiltersChange={change} onNextPage={() => undefined} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Sorteren" }), { target: { value: "size:desc" } });
    expect(change).toHaveBeenCalledWith({ outcome: "converted", sort: "size", direction: "desc" });
  });
  it("routes /ledger to its own workspace", () => {
    expect(ROUTE_PATHS.ledger).toBe("/ledger");
    expect(getRouteFromPathname("/ledger")).toBe("ledger");
  });

  it("keeps the history rows readable and moves forensic reasons into the evidence drawer", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);

    expect(screen.getByText("Converted Film")).toBeInTheDocument();
    expect(screen.getAllByText(/H\.264/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Was al AV1 bij binnenkomst; nooit door dit platform omgezet.")).not.toBeInTheDocument();

    // Regiekamer slice 7: the row itself is the control that opens the evidence; nothing is marked before a choice.
    const nativeRow = screen.getByText("Native Film").closest("tr");
    expect(nativeRow).not.toBeNull();
    for (const button of screen.getAllByRole("button", { name: /^Bewijs bekijken:/ })) expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(nativeRow as HTMLElement).getByRole("button", { name: "Bewijs bekijken: Native Film" }));
    expect(within(nativeRow as HTMLElement).getByRole("button", { hidden: true, name: "Bewijs bekijken: Native Film" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { hidden: true, name: "Bewijs bekijken: Converted Film · S03E05" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Was al AV1 bij binnenkomst; nooit door dit platform omgezet.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Native Film" })).toBeInTheDocument();
  });

  it("explains an empty result instead of showing a bare table", () => {
    render(<LedgerWorkspace data={{ items: [], page: { limit: 50, offset: 0, returned: 0, total: 0, hasMore: false } }} error={null} loading={false} filters={{ origin: "converted" }} onFiltersChange={() => undefined} onNextPage={() => undefined} />);

    expect(screen.getByText(/Geen bestanden/i)).toBeInTheDocument();
    // No table with only headers.
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("names the episode so one row is one file", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);

    expect(screen.getByText("S03E05")).toBeInTheDocument();
  });

  it("clears all active filters from an empty result", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={{ ...payload, items: [], page: { ...payload.page, total: 0 } }} error={null} loading={false} filters={{ origin: "converted", search: "missing" }} onFiltersChange={change} onNextPage={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    expect(change).toHaveBeenCalledWith({});
  });

  it("keeps daily filters visible and technical filters behind one disclosure", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);

    // Regiekamer slice 7: the outcome is a row of segment buttons with the same six values as the former select.
    const outcome = within(screen.getByRole("group", { name: "Uitkomst" }));
    expect(outcome.getAllByRole("button").map((button) => button.textContent)).toEqual(["Alle uitkomsten", "Omgezet", "Bewust behouden", "Mislukt", "In verwerking", "Nog niet aangeboden"]);
    expect(outcome.getByRole("button", { name: "Alle uitkomsten" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: "Periode" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Sorteren" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Zoeken" })).toBeInTheDocument();
    const advanced = screen.getByText("Meer filters").closest("details");
    expect(advanced).not.toBeNull();
    expect(advanced).not.toHaveAttribute("open");

    fireEvent.click(screen.getByText("Meer filters"));
    expect(advanced).toHaveAttribute("open");
    expect(screen.getByRole("combobox", { name: "Huidige codec" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Broncodec bij verwerking" })).toBeInTheDocument();
  });

  it("changes current-codec filtering without overwriting the historical source filter", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{ sourceCodec: "h264" }} onFiltersChange={change} onNextPage={() => undefined} />);
    expect(screen.getByText("1 actief")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Huidige codec" }), { target: { value: "av1" } });
    expect(change).toHaveBeenCalledWith({ sourceCodec: "h264", currentCodec: "av1" });
    expect(screen.queryByRole("option", { name: "Andere codec" })).not.toBeInTheDocument();
  });

  it("does not present a rejected candidate as current storage or realized savings", () => {
    const rejected = { ...payload.items[0], outcome: "failed" as const, origin: "not-converted" as const, currentCodec: "h264", sizeBytes: 4000 };
    render(<LedgerWorkspace data={{ ...payload, items: [rejected] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    expect(screen.getByText("Geen gerealiseerde winst")).toBeInTheDocument();
    expect(screen.queryByText("75%")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Bewijs bekijken:/ }));
    expect(screen.getByText("Huidig bestand").nextElementSibling).toHaveTextContent("4 KB");
    expect(screen.getByText("Geregistreerde kandidaatuitvoer").nextElementSibling).toHaveTextContent("1 KB · geen bewezen vervanging");
  });

  it("does not invent an AV1 output for retained sources", () => {
    const retained = { ...payload.items[0], outcome: "retained" as const, outputCodec: null, outputSizeBytes: null, savingPercent: null };
    render(<LedgerWorkspace data={{ ...payload, items: [retained] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    expect(screen.getByText("H.264 · behouden")).toBeInTheDocument();
    expect(screen.getByText("Geen omzetting")).toBeInTheDocument();
    expect(screen.queryByText("H264 → AV1")).not.toBeInTheDocument();
  });

  it("changes the outcome with the same values as before and keeps the other filters", () => {
    const change = vi.fn();
    const props = { data: payload, error: null, loading: false, onFiltersChange: change, onNextPage: () => undefined };
    const { rerender } = render(<LedgerWorkspace {...props} filters={{ search: "Film" }} />);
    fireEvent.click(within(screen.getByRole("group", { name: "Uitkomst" })).getByRole("button", { name: "Mislukt" }));
    expect(change).toHaveBeenLastCalledWith({ search: "Film", outcome: "failed" });
    rerender(<LedgerWorkspace {...props} filters={{ search: "Film", outcome: "failed" }} />);
    const outcome = within(screen.getByRole("group", { name: "Uitkomst" }));
    expect(outcome.getByRole("button", { name: "Mislukt" })).toHaveAttribute("aria-pressed", "true");
    expect(outcome.getByRole("button", { name: "Alle uitkomsten" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(outcome.getByRole("button", { name: "Alle uitkomsten" }));
    expect(change).toHaveBeenLastCalledWith({ search: "Film", outcome: undefined });
  });

  it("opens Meer filters by itself when a hidden filter is active and changes the origin", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{ origin: "converted" }} onFiltersChange={change} onNextPage={() => undefined} />);
    expect(screen.getByText("Meer filters").closest("details")).toHaveAttribute("open");
    fireEvent.change(screen.getByRole("combobox", { name: "Herkomst" }), { target: { value: "native-av1" } });
    expect(change).toHaveBeenCalledWith({ origin: "native-av1" });
    fireEvent.change(screen.getByRole("combobox", { name: "Broncodec bij verwerking" }), { target: { value: "h265" } });
    expect(change).toHaveBeenLastCalledWith({ origin: "converted", sourceCodec: "h265" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Zoeken" }), { target: { value: "Zorro" } });
    expect(change).toHaveBeenLastCalledWith({ origin: "converted", search: "Zorro" });
  });

  it("groups the rows per local calendar day with unknown completion times last", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 12, 12));
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).toISOString();
    const items = [
      { ...payload.items[1]!, mediaId: 10, title: "Loopt nog", outcome: "processing" as const, reason: "Wordt op dit moment door Tdarr verwerkt." },
      { ...payload.items[0]!, mediaId: 11, title: "Net na middernacht", secondaryTitle: null, completedAt: at(12, 0, 0) },
      { ...payload.items[0]!, mediaId: 12, title: "Net voor middernacht", secondaryTitle: null, completedAt: at(11, 23, 59) },
      { ...payload.items[0]!, mediaId: 13, title: "Ochtend", secondaryTitle: null, completedAt: at(11, 8, 5) },
    ];
    render(<LedgerWorkspace data={{ ...payload, items }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const table = screen.getByRole("table", { name: "Geschiedenis per bestand" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Titel", "Uitkomst", "Toelichting", "Besparing", "Afgerond"]);
    const bodies = [...table.querySelectorAll("tbody")].map((body) => ({
      heading: body.querySelector(".ds-rows__group th")?.textContent,
      titles: [...body.querySelectorAll(".gs-cell__name")].map((cell) => cell.textContent),
    }));
    expect(bodies).toEqual([
      { heading: "Donderdag 12 november", titles: ["Net na middernacht"] },
      { heading: "Woensdag 11 november", titles: ["Net voor middernacht", "Ochtend"] },
      { heading: "Nog niet afgerond", titles: ["Loopt nog"] },
    ]);
    // Within a day the row shows the hour; without a completion time a running file says so and nothing is invented.
    const cells = (title: string) => [...screen.getByText(title).closest("tr")!.querySelectorAll("td")].map((cell) => cell.textContent);
    expect(cells("Ochtend")[4]).toBe("08:05");
    expect(cells("Loopt nog")[4]).toBe("Nu actief");
  });

  it("keeps the server order without day headings when the list is not sorted by completion", () => {
    const items = [
      { ...payload.items[0]!, mediaId: 21, title: "Alfa", secondaryTitle: null, completedAt: new Date(2026, 7, 30, 11).toISOString() },
      { ...payload.items[1]!, mediaId: 22, title: "Bravo" },
      { ...payload.items[0]!, mediaId: 23, title: "Charlie", secondaryTitle: null, completedAt: new Date(2026, 7, 29, 9).toISOString() },
    ];
    render(<LedgerWorkspace data={{ ...payload, items }} error={null} loading={false} filters={{ sort: "title", direction: "asc" }} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const table = screen.getByRole("table", { name: "Geschiedenis per bestand" });
    expect(table.querySelector(".ds-rows__group")).toBeNull();
    expect([...table.querySelectorAll(".gs-cell__name")].map((cell) => cell.textContent)).toEqual(["Alfa", "Bravo", "Charlie"]);
    // Without day headings each row carries its full completion date; unknown is a dash, not a date.
    const cells = (title: string) => [...screen.getByText(title).closest("tr")!.querySelectorAll("td")].map((cell) => cell.textContent);
    expect(cells("Alfa")[4]).toMatch(/30 aug\.? 2026/);
    const bravo = screen.getByText("Bravo").closest("tr")!.querySelectorAll("td")[4]!;
    expect(bravo.querySelector("[aria-hidden='true']")).toHaveTextContent("—");
    // The dash is decoration; assistive technology hears what it means.
    expect(bravo.querySelector(".ds-visually-hidden")).toHaveTextContent("Nog niet afgerond");
  });

  it("shows each outcome as a tag with an icon, the failure reason in the row and a kept file as a calm final decision", () => {
    const failed = { ...payload.items[0]!, mediaId: 31, title: "Kapot", secondaryTitle: null, outcome: "failed" as const, origin: "not-converted" as const, reason: "Mislukt (encode-command-failed) in fase encode: Encoder kon niet starten" };
    const kept = { ...payload.items[0]!, mediaId: 32, title: "Bewaard", secondaryTitle: null, outcome: "retained" as const, outputCodec: null, outputSizeBytes: null, savingPercent: null, reason: "Bewust behouden (quality-size-tradeoff): VMAF 93,1 bij 82% van de bron." };
    render(<LedgerWorkspace data={{ ...payload, items: [payload.items[0]!, failed, kept, payload.items[1]!] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const row = (title: string) => screen.getByText(title).closest("tr") as HTMLElement;
    const tag = (title: string) => row(title).querySelector(".ds-tag") as HTMLElement;
    expect(tag("Converted Film")).toHaveTextContent("Omgezet");
    expect(tag("Converted Film")).toHaveClass("ds-tag--ok");
    expect(tag("Kapot")).toHaveTextContent("Mislukt");
    expect(tag("Kapot")).toHaveClass("ds-tag--danger");
    expect(tag("Native Film")).toHaveTextContent("Nog niet aangeboden");
    // Status never by colour alone: every tag has an icon next to its word.
    for (const title of ["Converted Film", "Kapot", "Bewaard", "Native Film"]) expect(tag(title).querySelector("svg")).not.toBeNull();
    // A failure is never hidden behind a click: a short summary in the row, the full recorded text in its description.
    expect(within(row("Kapot")).getByText("Encoder kon niet starten")).toBeVisible();
    // Kept on purpose is a safe final decision: its own word, no warning or danger tone, and the reason in plain words.
    expect(tag("Bewaard")).toHaveTextContent("Bewust behouden");
    expect(tag("Bewaard").className).toBe("ds-tag");
    expect(within(row("Bewaard")).getByText("Kwaliteit en bestandsgrootte konden niet tegelijk verbeteren")).toBeInTheDocument();
    expect(screen.getByText(/Bewust behouden is een veilig eindbesluit, geen fout\./)).toBeInTheDocument();
    // Technical identifiers stay in the evidence.
    expect(screen.queryByText("/movies/a.mkv")).not.toBeInTheDocument();
    expect(within(row("Converted Film")).getByText("3 KB · 75%")).toBeInTheDocument();
  });

  it("says the reason that kept rows share once above the list, keeps other reasons and every failure in its row", () => {
    const standard = "Kwaliteit en bestandsgrootte konden niet tegelijk verbeteren";
    const kept = (mediaId: number, title: string, reason = "Bewust behouden (quality-size-tradeoff): VMAF 93,1 bij 82% van de bron.") =>
      ({ ...payload.items[0]!, mediaId, title, secondaryTitle: null, outcome: "retained" as const, origin: "not-converted" as const, outputCodec: null, outputSizeBytes: null, savingPercent: null, reason });
    const failed = (mediaId: number, title: string) => ({ ...payload.items[0]!, mediaId, title, secondaryTitle: null, outcome: "failed" as const, origin: "not-converted" as const, reason: "Mislukt (encode-command-failed) in fase encode: Encoder kon niet starten" });
    const items = [kept(41, "Een"), kept(42, "Twee"), kept(43, "Drie"), kept(44, "Vier", "Bewust behouden (onbekend)"), failed(45, "Kapot"), failed(46, "Stuk")];
    render(<LedgerWorkspace data={{ ...payload, items, page: { ...payload.page, returned: 6, total: 6 } }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const legend = document.querySelector(".gs-legend") as HTMLElement;
    expect(legend).toHaveTextContent(`Bewust behouden bij 3 van de 6 getoonde bestanden: ${standard}`);
    // Said once, above the rows: not in any row.
    expect(screen.getAllByText(standard)).toHaveLength(1);
    expect(legend.closest("table")).toBeNull();
    const row = (title: string) => screen.getByText(title).closest("tr") as HTMLElement;
    expect(row("Een")).toHaveTextContent("H.264 · behouden");
    expect(row("Een")).not.toHaveTextContent(standard);
    // A reason that differs from the shared one stays in its row; a failure is never moved out of its row.
    expect(within(row("Vier")).getByText("Reden niet vastgelegd")).toBeInTheDocument();
    for (const title of ["Kapot", "Stuk"]) expect(within(row(title)).getByText("Encoder kon niet starten")).toBeVisible();
    // The row button keeps its name and is described by the outcome and the reason, also the one said above the list.
    const button = screen.getByRole("button", { name: "Bewijs bekijken: Een" });
    expect(button).toHaveAccessibleDescription(`Bewust behouden H.264 · behouden ${standard}`);
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Vier" })).toHaveAccessibleDescription("Bewust behouden H.264 · behouden Reden niet vastgelegd");
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Kapot" })).toHaveAccessibleDescription("Mislukt Mislukt (encode-command-failed) in fase encode: Encoder kon niet starten");
    expect(screen.getAllByText("Encoder kon niet starten")).toHaveLength(2);
  });

  it("shows a short technical failure as one line in words and keeps the full text for the description and the dossier", () => {
    const full = "Mislukt (quality-threshold-failed) in fase Post-encode kwaliteitsvergelijking: VMAF 94.809 < 95; proefmeting=96.201; eindmeting=94.809; verschil=-1.392";
    const failed = { ...payload.items[0]!, mediaId: 51, title: "Grens", secondaryTitle: null, outcome: "failed" as const, origin: "not-converted" as const, reason: full };
    render(<LedgerWorkspace data={{ ...payload, items: [failed] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const cell = screen.getByText("Grens").closest("tr")!.querySelectorAll("td")[2]!;
    expect(within(cell).getByText("VMAF 94,8 onder de grens van 95")).toBeVisible();
    expect(within(cell).getByText(full)).not.toBeVisible();
    const button = screen.getByRole("button", { name: "Bewijs bekijken: Grens" });
    expect(button).toHaveAccessibleDescription(`Mislukt ${full}`);
    fireEvent.click(button);
    expect(within(screen.getByRole("region", { name: "Grens" })).getByText(full)).toBeInTheDocument();
  });

  it("marks a row whose only line moved above the list instead of leaving it empty", () => {
    const kept = (mediaId: number, title: string) => ({ ...payload.items[0]!, mediaId, title, secondaryTitle: null, outcome: "retained" as const, origin: "not-converted" as const, sourceCodec: null, outputCodec: null, outputSizeBytes: null, savingPercent: null, reason: "Bewust behouden (quality-size-tradeoff)" });
    render(<LedgerWorkspace data={{ ...payload, items: [kept(61, "Een"), kept(62, "Twee")] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const cell = screen.getByText("Een").closest("tr")!.querySelectorAll("td")[2]!;
    expect(cell).toHaveTextContent(/^Zie reden boven$/);
    expect(cell.querySelector("[aria-hidden='true']")).toHaveTextContent("Zie reden boven");
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Een" })).toHaveAccessibleDescription("Bewust behouden Kwaliteit en bestandsgrootte konden niet tegelijk verbeteren");
  });

  it("shows no legend when no reason is shared by two rows", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    expect(document.querySelector(".gs-legend")).toBeNull();
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Native Film" })).toHaveAccessibleDescription("Nog niet aangeboden Was al AV1");
  });

  it("shows a dash, not zero, when the saving of a conversion was not measured", () => {
    const unmeasured = { ...payload.items[0]!, sourceSizeBytes: null, outputSizeBytes: null, savingPercent: null };
    render(<LedgerWorkspace data={{ ...payload, items: [unmeasured] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const saving = screen.getByText("Converted Film").closest("tr")!.querySelectorAll("td")[3]!;
    expect(saving).toHaveTextContent("—");
    expect(saving).toHaveTextContent("Niet gemeten");
    expect(saving.textContent).not.toMatch(/\b0\b/);
  });

  it("uses real artwork for the thumbnail and never an invented image", () => {
    const withPoster = { ...payload.items[0]!, posterUrl: "https://image.example/poster.jpg" };
    render(<LedgerWorkspace data={{ ...payload, items: [withPoster, payload.items[1]!] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const image = screen.getByText("Converted Film").closest("tr")!.querySelector("img");
    expect(image).toHaveAttribute("src", "/api/artwork?variant=thumb&url=https%3A%2F%2Fimage.example%2Fposter.jpg");
    expect(image).toHaveAttribute("alt", "");
    expect(screen.getByText("Native Film").closest("tr")!.querySelector("img")).toBeNull();
    expect(screen.getByText("Native Film").closest("tr")!.querySelector(".ds-poster")).not.toBeNull();
  });

  it("keeps the summary of the whole selection with its numbers", () => {
    const summary = { verifiedConversions: 1234, savedBytes: 2_500_000_000_000, sourceBytes: 5_000_000_000_000, savingPercent: 50.5 };
    const { rerender } = render(<LedgerWorkspace data={{ ...payload, summary }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    expect(screen.getByText(/^Deze volledige selectie/)).toHaveTextContent("Deze volledige selectie: 1.234 geverifieerde conversies met bekende bron- en uitvoergrootte · 2,5 TB bewezen ruimtewinst · 50,5% gewogen besparing.");
    rerender(<LedgerWorkspace data={{ ...payload, summary: { ...summary, savingPercent: null } }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    expect(screen.getByText(/^Deze volledige selectie/)).toHaveTextContent("Deze volledige selectie: 1.234 geverifieerde conversies met bekende bron- en uitvoergrootte · 2,5 TB bewezen ruimtewinst.");
    expect(screen.queryByText(/deze pagina:/i)).not.toBeInTheDocument();
  });

  it("shows a skeleton at once while loading and keeps the filters usable", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={null} error={null} loading filters={{}} onFiltersChange={change} onNextPage={() => undefined} />);
    expect(screen.getByRole("status")).toHaveTextContent("Geschiedenis laden…");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText(/Nog geen uitkomsten|Geen bestanden/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Alle pogingen" })).toBeEnabled();
    fireEvent.click(within(screen.getByRole("group", { name: "Uitkomst" })).getByRole("button", { name: "Omgezet" }));
    expect(change).toHaveBeenCalledWith({ outcome: "converted" });
    fireEvent.change(screen.getByRole("combobox", { name: "Periode" }), { target: { value: "custom" } });
    expect(screen.getByLabelText("Afgerond vanaf")).toBeEnabled();
  });

  it("tells an empty history apart from filters that match nothing", () => {
    const empty = { items: [], page: { limit: 50, offset: 0, returned: 0, total: 0, hasMore: false } };
    const props = { data: empty, error: null, loading: false, onFiltersChange: () => undefined, onNextPage: () => undefined };
    const { rerender } = render(<LedgerWorkspace {...props} filters={{}} />);
    expect(screen.getByText("Nog geen uitkomsten")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Filters wissen" })).not.toBeInTheDocument();
    rerender(<LedgerWorkspace {...props} filters={{ outcome: "failed" }} />);
    expect(screen.getByText("Geen bestanden passen bij deze filters")).toBeInTheDocument();
    expect(screen.queryByText("Nog geen uitkomsten")).not.toBeInTheDocument();
    // One reset control, in the empty state itself.
    expect(screen.getAllByRole("button", { name: "Filters wissen" })).toHaveLength(1);
    rerender(<LedgerWorkspace {...props} filters={{}} pageIndex={2} />);
    expect(screen.getByText(/Deze pagina is leeg doordat de resultaten veranderd zijn/)).toBeInTheDocument();
  });

  it("reports an error once at the list with a retry, and keeps the last results marked as stale", () => {
    const retry = vi.fn();
    const props = { loading: false, filters: {}, onFiltersChange: () => undefined, onNextPage: () => undefined, onRetry: retry };
    const { rerender } = render(<LedgerWorkspace {...props} data={null} error="Het herkomstregister is niet beschikbaar." />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Het herkomstregister is niet beschikbaar.");
    // No empty state next to an error: nothing is known about the list.
    expect(screen.queryByText("Nog geen uitkomsten")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw proberen" }));
    expect(retry).toHaveBeenCalledOnce();

    rerender(<LedgerWorkspace {...props} data={payload} error="Tijdelijk niet bereikbaar." stale />);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Tijdelijk niet bereikbaar. De laatst geladen resultaten blijven zichtbaar.");
    expect(screen.getByText("Converted Film")).toBeInTheDocument();
    expect(screen.getByText("Verouderd")).toBeInTheDocument();
  });

  it("says when the list is refreshing in the background", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} refreshing filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    expect(screen.getByText("Geschiedenis wordt op de achtergrond bijgewerkt…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Vorige pagina" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Volgende pagina" })).toBeDisabled();
  });

  it("follows the chosen row through a refresh and keeps the dossier open when that file leaves the list", () => {
    const props = { error: null, loading: false, filters: {}, onFiltersChange: () => undefined, onNextPage: () => undefined };
    const gone = "Een vernieuwing haalde dit bestand uit de lijst; de rij en het dossier blijven staan tot je sluit.";
    const { rerender } = render(<LedgerWorkspace {...props} data={payload} />);
    fireEvent.click(screen.getByRole("button", { name: "Bewijs bekijken: Converted Film · S03E05" }));
    const dialog = screen.getByRole("region", { name: "Converted Film" });
    expect(within(dialog).getByText("Omgezet door dit platform")).toBeInTheDocument();
    expect(within(dialog).getByText("/movies/a.mkv")).toBeInTheDocument();
    expect(within(dialog).queryByText(gone)).not.toBeInTheDocument();
    const evidence = dialog.querySelector(".ledger-evidence");
    expect(evidence).not.toBeNull();
    // A poll brings a new verdict for the same file: the drawer shows it, it does not keep the old snapshot.
    rerender(<LedgerWorkspace {...props} data={{ ...payload, items: [{ ...payload.items[0]!, reason: "Nieuwe uitleg na controle." }, payload.items[1]!] }} />);
    expect(within(screen.getByRole("region", { name: "Converted Film" })).getByText("Nieuwe uitleg na controle.")).toBeInTheDocument();
    // A poll moves the file off this page while the operator is reading: the dossier stays, with one plain line.
    rerender(<LedgerWorkspace {...props} data={{ ...payload, items: [payload.items[1]!] }} />);
    const kept = screen.getByRole("region", { name: "Converted Film" });
    expect(within(kept).getByText(gone)).toBeInTheDocument();
    // Still the same file, as the list last had it, and the same mounted evidence (no remount, no new request).
    expect(within(kept).getByText("S03E05")).toBeInTheDocument();
    expect(within(kept).getByText("/movies/a.mkv")).toBeInTheDocument();
    expect(within(kept).getByText("Nieuwe uitleg na controle.")).toBeInTheDocument();
    expect(kept.querySelector(".ledger-evidence")).toBe(evidence);
    expect(screen.getByRole("button", { hidden: true, name: "Bewijs bekijken: Native Film" })).toHaveAttribute("aria-pressed", "false");
    // The file comes back: the line goes, the row is marked again, the evidence is still the same mount.
    rerender(<LedgerWorkspace {...props} data={payload} />);
    const back = screen.getByRole("region", { name: "Converted Film" });
    expect(within(back).queryByText(gone)).not.toBeInTheDocument();
    expect(back.querySelector(".ledger-evidence")).toBe(evidence);
    expect(screen.getByRole("button", { hidden: true, name: "Bewijs bekijken: Converted Film · S03E05" })).toHaveAttribute("aria-pressed", "true");
    // Only the operator closes it.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: /Film/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Converted Film · S03E05" })).toHaveAttribute("aria-pressed", "false");
  });

  it("returns focus to the row that opened the dossier, also when the click itself did not focus it", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    // Safari does not focus a button on click or tap; fireEvent.click does not either.
    fireEvent.click(screen.getByRole("button", { name: "Bewijs bekijken: Native Film" }));
    // De plank: the dossier opens under its row; the focus stays where the operator is.
    const dossier = screen.getByRole("region", { name: "Native Film" });
    expect(dossier).not.toContainElement(document.activeElement as HTMLElement);
    fireEvent.click(within(dossier).getByRole("button", { name: "Sluiten" }));
    expect(screen.queryByRole("region", { name: /Film/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Native Film" })).toHaveFocus();
  });

  it("returns focus to the list when the row of the closed dossier is no longer there", () => {
    const props = { error: null, loading: false, filters: {}, onFiltersChange: () => undefined, onNextPage: () => undefined };
    const { rerender } = render(<LedgerWorkspace {...props} data={payload} />);
    fireEvent.click(screen.getByRole("button", { name: "Bewijs bekijken: Converted Film · S03E05" }));
    rerender(<LedgerWorkspace {...props} data={{ ...payload, items: [payload.items[1]!] }} />);
    fireEvent.click(within(screen.getByRole("region", { name: "Converted Film" })).getByRole("button", { name: "Sluiten" }));
    expect(screen.queryByRole("region", { name: /Film/ })).not.toBeInTheDocument();
    // The first row that is there, not <body>.
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Native Film" })).toHaveFocus();

    // Without any row left the chosen outcome segment takes the focus.
    cleanup();
    const second = render(<LedgerWorkspace {...props} data={payload} />);
    fireEvent.click(screen.getByRole("button", { name: "Bewijs bekijken: Native Film" }));
    second.rerender(<LedgerWorkspace {...props} data={{ ...payload, items: [] }} />);
    fireEvent.click(within(screen.getByRole("region", { name: "Native Film" })).getByRole("button", { name: "Sluiten" }));
    expect(screen.queryByRole("region", { name: /Film/ })).not.toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Uitkomst" })).getByRole("button", { name: "Alle uitkomsten" })).toHaveFocus();
  });

  it("opens the dossier from anywhere in the row and marks the chosen row as selected (Rust)", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const row = screen.getByText("Native Film").closest("tr")!;
    expect(row).toHaveAttribute("aria-selected", "false");
    fireEvent.click(row.querySelectorAll("td")[2]!);
    expect(screen.getByRole("region", { name: "Native Film" })).toBeInTheDocument();
    expect(row).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Converted Film").closest("tr")).toHaveAttribute("aria-selected", "false");
  });

  it("closes the drawer with its button and marks no row afterwards", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Bewijs bekijken: Native Film" }));
    fireEvent.click(within(screen.getByRole("region", { name: "Native Film" })).getByRole("button", { name: "Sluiten" }));
    expect(screen.queryByRole("region", { name: /Film/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bewijs bekijken: Native Film" })).toHaveAttribute("aria-pressed", "false");
  });

  it("opens the dossier in place under its own row, and Escape closes it and returns to the row", () => {
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const button = screen.getByRole("button", { name: "Bewijs bekijken: Converted Film · S03E05" });
    fireEvent.click(button);
    const row = button.closest("tr")!;
    const dossier = screen.getByRole("region", { name: "Converted Film" });
    // The next table row holds the dossier, over the full width of the table; nothing opens beside the page.
    expect(row.nextElementSibling).toContainElement(dossier);
    expect(row.nextElementSibling!.querySelector("td")).toHaveAttribute("colspan", "5");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAttribute("aria-controls", dossier.id);
    // A second click on the same row closes it again.
    fireEvent.click(button);
    expect(screen.queryByRole("region", { name: "Converted Film" })).not.toBeInTheDocument();
    fireEvent.click(button);
    // A search field keeps its own Escape.
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Zoeken" }), { key: "Escape" });
    expect(screen.getByRole("region", { name: "Converted Film" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Converted Film" })).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it("draws the source as an outline and the output as its fill, on one scale per page", () => {
    const item = payload.items[0]!;
    const half = { ...item, mediaId: 71, title: "Half", secondaryTitle: null, sourceSizeBytes: 2000, outputSizeBytes: 1500, savingPercent: 25 };
    const kept = { ...item, mediaId: 72, title: "Bewaard", secondaryTitle: null, outcome: "retained" as const, origin: "not-converted" as const, sourceSizeBytes: 3000, outputSizeBytes: null, savingPercent: null, reason: "Bewust behouden (quality-size-tradeoff)" };
    const grown = { ...item, mediaId: 73, title: "Groter", secondaryTitle: null, sourceSizeBytes: 1000, outputSizeBytes: 1200, savingPercent: null };
    const failed = { ...item, mediaId: 74, title: "Kapot", secondaryTitle: null, outcome: "failed" as const, origin: "not-converted" as const, reason: "Mislukt (encode-command-failed) in fase encode: Encoder kon niet starten" };
    render(<LedgerWorkspace data={{ ...payload, items: [item, half, kept, grown, failed, payload.items[1]!] }} error={null} loading={false} filters={{}} onFiltersChange={() => undefined} onNextPage={() => undefined} />);
    const measure = (title: string) => screen.getByText(title).closest("tr")!.querySelector<HTMLElement>(".gs-measure");
    // The largest source on this page is the full width; every other source is drawn on that same scale.
    expect(measure("Converted Film")).toHaveStyle({ width: "100%" });
    expect(measure("Converted Film")!.firstElementChild).toHaveStyle({ width: "25%" });
    expect(measure("Converted Film")).toHaveAccessibleName("Bron 4 KB, nu 1 KB");
    expect(measure("Half")).toHaveStyle({ width: "50%" });
    expect(measure("Half")!.firstElementChild).toHaveStyle({ width: "75%" });
    // Kept: the source stays, so the outline is full. A larger output is a full outline, never a negative gain.
    expect(measure("Bewaard")).toHaveStyle({ width: "75%" });
    expect(measure("Bewaard")!.firstElementChild).toHaveStyle({ width: "100%" });
    expect(measure("Bewaard")).toHaveAccessibleName("Bron 3 KB, behouden");
    expect(measure("Groter")!.firstElementChild).toHaveStyle({ width: "100%" });
    // A failure shows its reason, not a size; a file that was never offered has nothing to measure.
    expect(measure("Kapot")).toBeNull();
    expect(within(screen.getByText("Kapot").closest("tr")!).getByText("Encoder kon niet starten")).toBeVisible();
    expect(measure("Native Film")).toBeNull();
  });

  it("offers the export only for the current results and switches to all attempts with the same call as before", () => {
    const change = vi.fn();
    render(<LedgerWorkspace data={payload} error={null} loading={false} filters={{ outcome: "converted", origin: "converted" }} onFiltersChange={change} onNextPage={() => undefined} />);
    expect(screen.getByRole("link", { name: "Gefilterde resultaten exporteren" })).toHaveAttribute("href", "/api/platform/ledger/export.csv?origin=converted&outcome=converted");
    expect(screen.getByRole("button", { name: "Huidige resultaten" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Alle pogingen" }));
    expect(change).toHaveBeenCalledWith({ outcome: "converted", origin: "converted", view: "attempts" });
  });
});
