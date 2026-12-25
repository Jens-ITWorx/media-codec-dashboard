// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

// Layout rules of the polish round after the Regiekamer redesign. jsdom does not lay out, so what a stylesheet must
// keep saying is asserted on its source.
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
/** The declarations of every rule whose selector list holds exactly this selector, outside or inside the given media query. */
function bodies(css: string, selector: string, media: string | null = null): string[] {
  let scope = "";
  if (media) {
    let from = 0;
    for (;;) {
      const start = css.indexOf(`@media ${media}`, from);
      if (start < 0) break;
      let depth = 0;
      let index = css.indexOf("{", start);
      const open = index;
      for (; index < css.length; index += 1) {
        if (css[index] === "{") depth += 1;
        if (css[index] === "}") { depth -= 1; if (depth === 0) break; }
      }
      scope += css.slice(open + 1, index);
      from = index;
    }
  } else {
    // Drop the media and container blocks: what is left is the rule for every width.
    scope = css.replace(/@(?:media|container)[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  }
  return [...scope.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => selectorList(match[1]!).includes(selector))
    .map((match) => match[2]!);
}
const last = (list: string[]): string => list[list.length - 1] ?? "";
/** The selectors of a selector list; a comma inside `:is()` or `:where()` does not separate two selectors. */
function selectorList(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of list) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) { out.push(current); current = ""; } else current += char;
  }
  out.push(current);
  return out.map((part) => part.replace(/\s+/g, " ").trim());
}

describe("afwerking: layout contracts", () => {
  it("shows the title of a library card on one line under the poster", () => {
    const css = read("src/components/LibraryWorkspaceRegie.css");
    expect(last(bodies(css, ".bib-card__title"))).toMatch(/color:\s*var\(--ds-text\)/);
    expect(bodies(css, ".bib-card__title").join(" ")).toMatch(/overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap/);
    // Three posters per row on a phone, in columns that may shrink: a long title never widens the grid.
    expect(last(bodies(css, ".bib-grid", "(max-width: 780px)"))).toMatch(/grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
    expect(last(bodies(css, ".bib-list .bib-card"))).toMatch(/min-width:\s*0/);
  });

  it("wraps the note of a pipeline stage instead of cutting off a blocker reason", () => {
    const css = read("src/components/ui/ui.css");
    const note = bodies(css, ".ds-pipeline__note").join(" ");
    // "Geen verwerkingsworker beschikbaar" under "Klaar" was cut with an ellipsis at 1440 px.
    expect(note).not.toMatch(/text-overflow|white-space:\s*nowrap|overflow:\s*hidden|line-clamp/);
    // It wraps between words: "bestand / en" and "automatisch / e toelating" at 800 px were breaks inside a word.
    const stage = [".ds-pipeline__note", ".ds-pipeline__label", ".ds-pipeline__value"].flatMap((selector) => [...bodies(css, selector), ...bodies(css, selector, "(max-width: 1180px)"), ...bodies(css, selector, "(max-width: 780px)")]).join(" ");
    expect(stage).not.toMatch(/overflow-wrap:\s*anywhere|word-break/);
    expect(note).toMatch(/overflow-wrap:\s*break-word/);
    expect(note).toMatch(/min-width:\s*0/);
    // Between phone and wide the note gets its own line under the value, so it has the whole width of the stage.
    expect(last(bodies(css, ".ds-pipeline__note", "(max-width: 1180px)"))).toMatch(/grid-column:\s*1 \/ -1/);
    // On a phone the label keeps its width; the note wraps in what is left.
    expect(last(bodies(css, ".ds-pipeline__stage", "(max-width: 780px)"))).toMatch(/grid-template-columns:\s*minmax\(max-content, 1fr\) auto minmax\(0, auto\)/);
    expect(last(bodies(css, ".ds-pipeline__note", "(max-width: 780px)"))).toMatch(/text-align:\s*right/);
  });

  it("lets a pipeline stage fill its cell when the note of another stage wraps", () => {
    const css = read("src/components/ui/ui.css");
    // The cells of one row are equally tall; the link is the only child of its cell and stretches with it, so the
    // accent of the current stage and the hover background reach the bottom of the row.
    expect(last(bodies(css, ".ds-pipeline li"))).toMatch(/display:\s*grid/);
    // Stretched, the link keeps its lines at the top (wide) or in the middle of the tap target (phone).
    expect(last(bodies(css, ".ds-pipeline__stage"))).toMatch(/align-content:\s*start/);
    expect(last(bodies(css, ".ds-pipeline__stage", "(max-width: 780px)"))).toMatch(/align-content:\s*center/);
  });

  it("has no Meer details on Overzicht any more", () => {
    // Afwerking slice 5: the figures of "Meer details" moved to their own screens; its layout rules went with it.
    // De plank (task 5) replaced the poster row of Net binnen by the shelf, so its rule is gone.
    const css = read("src/components/OverviewWorkspace.css");
    expect(css).not.toMatch(/\.ov-more|overview-context-grid/);
    expect(read("src/components/OverviewPartsRegie.css").trim()).toBe("");
    // A Te doen line is one line on a wide screen: the title is cut with an ellipsis, it may wrap on a phone.
    expect(last(bodies(css, ".ov-todo__title"))).toMatch(/white-space:\s*nowrap/);
    expect(last(bodies(css, ".ov-todo__title", "(max-width: 780px)"))).toMatch(/white-space:\s*normal/);
  });

  it("shows the tabs of Verwerking on a phone as one row that scrolls inside its own container", () => {
    const css = read("src/components/SharedPartsRegie.css");
    const list = last(bodies(css, ".detail-tabs"));
    expect(list).toMatch(/display:\s*flex;[^}]*flex-wrap:\s*nowrap/);
    expect(list).toMatch(/max-width:\s*100%;[^}]*overflow-x:\s*auto/);
    expect(last(bodies(css, ".app-shell .detail-tab"))).toMatch(/flex:\s*0 0 auto;[^}]*white-space:\s*nowrap/);
    expect(last(bodies(css, ".app-shell .detail-tab", "(max-width: 780px)"))).toMatch(/min-height:\s*var\(--ds-tap-target\)/);
    expect(read("src/design/tokens.css")).toMatch(/--ds-tap-target:\s*44px/);
    // The chosen tab as every chosen filter of the app: ink words in an ink frame, not colour alone.
    expect(last(bodies(css, ".app-shell .detail-tab[aria-selected=\"true\"]"))).toMatch(/color:\s*var\(--ds-text\);[^}]*box-shadow:\s*inset 0 0 0 1px var\(--ds-text\)/);
    // A focused tab draws its ring inside the row, where the scroll container cannot clip it.
    expect(last(bodies(css, ".app-shell .detail-tab:focus-visible"))).toMatch(/box-shadow:\s*inset 0 0 0 3px var\(--ds-accent\)/);
    // The tab list is the tablist of SegmentedTabs, which marks the chosen tab with aria-selected.
    expect(read("src/components/SegmentedTabs.tsx")).toMatch(/aria-selected=\{isActive\}/);
  });

  it("lays the page header out in two tidy rows on a phone, for one and for two actions", () => {
    const css = read("src/components/RouteHeader.css");
    const phone = "(max-width: 780px)";
    // Title and icon buttons on the first row; freshness and source status on the second. The export button
    // ended up alone on a second row and "Bijgewerkt 09:31:03" broke over two lines.
    const header = last(bodies(css, ".route-header .ds-page-header", phone));
    expect(header).toMatch(/display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto auto;[^}]*align-items:\s*center/);
    // Copy and actions give their children to that grid.
    expect(last(bodies(css, ".route-header :is(.ds-page-header__copy, .ds-page-header__actions)", phone))).toMatch(/display:\s*contents/);
    expect(last(bodies(css, ".route-header .ds-page-header h1", phone))).toMatch(/grid-area:\s*1 \/ 1/);
    // One action sits in the last column; with two the first one stands before it. Never a second row of buttons.
    expect(last(bodies(css, ".route-header .ds-page-header__actions > .ds-button", phone))).toMatch(/grid-row:\s*1;[^}]*grid-column:\s*2/);
    // A source status wider than the buttons widens their columns; the buttons keep their own size at the end.
    expect(last(bodies(css, ".route-header .ds-page-header__actions > .ds-button", phone))).toMatch(/justify-self:\s*end/);
    expect(last(bodies(css, ".route-header .ds-page-header__actions > .ds-button:last-child", phone))).toMatch(/grid-column:\s*3/);
    expect(last(bodies(css, ".route-header .ds-page-header p", phone))).toMatch(/grid-area:\s*2 \/ 1;[^}]*margin:\s*0/);
    expect(last(bodies(css, ".route-header .route-header__phone-status", phone))).toMatch(/display:\s*inline-flex;[^}]*grid-area:\s*2 \/ 2 \/ auto \/ -1;[^}]*justify-self:\s*end/);
    // The read-only mark of Grootste besparing takes its own row instead of squeezing the second one.
    expect(last(bodies(css, ".route-header .ds-page-header__actions > .ds-status", phone))).toMatch(/grid-area:\s*3 \/ 1 \/ auto \/ -1;[^}]*justify-self:\s*start/);
    // The markup the placement relies on: the status, an optional mark, then the buttons, the last one last.
    const source = read("src/components/RouteHeader.tsx");
    const order = ["route-header__phone-status", "Alleen-lezen controle", "onClick={onRefresh}", "href={mediaExportUrl}"].map((part) => source.indexOf(part));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    // Above the phone width nothing changes: the shared header rule of ui.css still lays the header out.
    expect(bodies(css, ".route-header .ds-page-header")).toEqual([]);
  });

  it("keeps secondary filters behind a button and keeps mobile filtering available", () => {
    const css = read("src/components/LibraryWorkspaceRegie.css");
    const phone = "(max-width: 780px)";
    // The filter drawer is available at every width, the sort controls keep their own layout.
    expect(last(bodies(css, ".bib-filters .bib-filters__toggle"))).toMatch(/display:\s*inline-flex/);
    expect(last(bodies(css, ".bib-filters__more:not(.bib-sort)"))).toMatch(/display:\s*contents/);
    expect(bodies(css, ".bib-filters__more", "(max-width: 1180px)").join(" ")).not.toMatch(/display/);
    // On a phone: the button shows, and while it is closed the filters, refinements, chips and reset are hidden.
    expect(last(bodies(css, ".bib-filters .bib-filters__toggle", phone))).toMatch(/display:\s*inline-flex/);
    for (const part of [".bib-filters__more", ".bib-filters__secondary", ".bib-chips", ".bib-filters__reset"]) {
      expect(last(bodies(css, `.bib-filters:not(.bib-filters--open) ${part}`, phone)), part).toMatch(/display:\s*none/);
    }
    // The title search shares the line with the button instead of taking a line of its own.
    expect(last(bodies(css, ".bib-field--search", phone))).not.toMatch(/flex-basis:\s*100%/);
  });

  it("keeps the Kwaliteit search available and offers secondary views behind Filters at every width", () => {
    const css = read("src/components/QualityWorkspaceRegie.css");
    const phone = "(max-width: 780px)";
    expect(last(bodies(css, ".kw .kw-filters__toggle"))).toMatch(/display:\s*inline-flex/);
    expect(last(bodies(css, ".kw-filters__more"))).toMatch(/display:\s*flex;[^}]*flex-wrap:\s*wrap/);
    expect(last(bodies(css, ".kw-filters__row"))).toMatch(/flex-wrap:\s*wrap;[^}]*align-items:\s*center/);
    expect(last(bodies(css, ".kw-filters:not(.kw-filters--open) :is(.kw-filters__views, .kw-filters__more, .kw-filters__row > .kw-chips)"))).toMatch(/display:\s*none/);
    expect(bodies(css, ".kw-filters__more", "(max-width: 1180px)").join(" ")).not.toMatch(/display/);
    // On a phone: the button shows; while it is closed the segments, sorting, Meer filters and active filters are hidden.
    expect(last(bodies(css, ".kw .kw-filters__toggle", phone))).toMatch(/display:\s*inline-flex/);
    for (const part of [".kw-filters__more", ".kw-chips--active"]) {
      expect(last(bodies(css, `.kw-filters:not(.kw-filters--open) ${part}`, phone)), part).toMatch(/display:\s*none/);
    }
    // The section and view switches and the decision tabs each scroll inside their own line; the search shares a line
    // with the button and grows without a literal width.
    expect(last(bodies(css, ".kw-filters__row > .kw-chips", phone))).toMatch(/overflow-x:\s*auto/);
    expect(last(bodies(css, ".kw-filters__views", phone))).toMatch(/flex:\s*1 1 100%;[^}]*overflow-x:\s*auto/);
    expect(bodies(css, ".kw-filters__views").join(" ")).toMatch(/display:\s*flex;[^}]*flex-wrap:\s*wrap/);
    expect(last(bodies(css, ".kw-field.kw-field--search", phone))).toMatch(/flex:\s*1 1 0/);
    // No compensation below the 44 px tap target on a phone.
    expect(bodies(css, ".kw .kw-filters .kw-seg button", phone).join(" ")).not.toMatch(/- 2px/);
  });

  it("lays out a Kwaliteit row on a phone: reason on its own line, numbers, tag and size together on the next", () => {
    const css = read("src/components/QualityWorkspaceRegie.css");
    const phone = "(max-width: 780px)";
    expect(last(bodies(css, ".kw .ds-rows__cell:nth-child(2)", phone))).toMatch(/flex:\s*1 0 100%/);
    expect(last(bodies(css, ".kw-cell--end", phone))).toMatch(/display:\s*flex;[^}]*align-items:\s*center/);
    // The column name in front of a number is decoration for sighted users only: no second reading.
    expect(last(bodies(css, ".kw-num[data-label]::before", phone))).toMatch(/content:\s*attr\(data-label\) " " \/ ""/);
    expect(last(bodies(css, ".kw-list__legend"))).toMatch(/gap:\s*var\(--ds-space-1\)/);
  });

  it("never breaks the status badge of an AV1 verification row inside a word", () => {
    const css = read("src/components/QualityPartsRegie.css");
    // The cells of a row may break anywhere (file names); the badge is words and wraps between them only.
    expect(last(bodies(css, ".av1-health-row > span"))).toMatch(/overflow-wrap:\s*anywhere/);
    const badge = last(bodies(css, ".av1-health-row > .quality-decision-badge"));
    expect(badge).toMatch(/overflow-wrap:\s*normal;[^}]*word-break:\s*normal;[^}]*hyphens:\s*manual/);
    expect(bodies(css, ".quality-decision-badge").join(" ")).toMatch(/white-space:\s*normal/);
    // On a phone "Waarschijnlijk kwaliteitsverlies" stood in a 92 px column: one column now, the badge under the title.
    const phone = "(max-width: 780px)";
    expect(last(bodies(css, ".av1-health-row", phone))).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(bodies(css, ".av1-health-row", phone).join(" ")).not.toMatch(/92px/);
    expect(last(bodies(css, ".av1-health-row > :nth-child(2)", phone))).toMatch(/grid-row:\s*1;[^}]*grid-column:\s*1/);
    expect(last(bodies(css, ".av1-health-row > :first-child", phone))).toMatch(/grid-row:\s*2;[^}]*grid-column:\s*1;[^}]*justify-self:\s*start/);
    expect(last(bodies(css, ".av1-health-row > :nth-child(3)", phone))).toMatch(/grid-row:\s*3;[^}]*grid-column:\s*1/);
    // The tags in the Kwaliteit rows may wrap too; they sit in cells that break anywhere and do not inherit that.
    expect(last(bodies(read("src/components/QualityWorkspaceRegie.css"), ".kw .ds-rows .ds-tag"))).toMatch(/white-space:\s*normal;[^}]*overflow-wrap:\s*normal/);
  });

  it("puts the two activity figures of Inzichten on one grid with the same gaps and the same edge", () => {
    const css = read("src/components/StatisticsPartsRegie.css");
    // Afwerking slice 4: the saving, the conversions and the average are key figures only. Since 2026-12-23 failed
    // attempts are a note under Voltooid, so two figures stay here.
    expect(read("src/components/StatisticsWorkspace.tsx").match(/<Stat label=/g)).toHaveLength(2);
    const row = last(bodies(css, ".stats-metric-row"));
    expect(row).toMatch(/grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
    expect(row).toMatch(/gap:\s*var\(--ds-space-4\)/);
    // Every figure has the same padding and the same hairline: no rule for the first one or for the ones after it.
    // One rule draws the key figures of every strip of Inzichten, on a phone too.
    const figures = read("src/components/LedgerWorkspaceRegie.css");
    expect(figures).toMatch(/\.gs-insights :is\(\.gs-tile, \.stats-metric, [^{]*\{[^}]*padding:\s*0 0 0 var\(--ds-space-3\);[^}]*border-left:\s*1px solid var\(--ds-line-soft\)/);
    expect(css + figures).not.toMatch(/\.stats-metric:first-child|\.stats-metric \+ \.stats-metric/);
  });

  it("never leaves an orphan in the key figures or the funnel of Inzichten", () => {
    const tsx = read("src/components/StatisticsWorkspace.tsx");
    const columns = (rule: string) => Number(/grid-template-columns:\s*repeat\((\d+), minmax\(0, 1fr\)\)/.exec(rule)?.[1]);
    // A fixed number of columns per breakpoint, each a divisor of the number of tiles: every row is full.
    // The funnel always has its eight stages (StatisticsWorkspace.test.tsx counts them in the markup).
    for (const [file, selector, tiles] of [["src/components/LedgerWorkspaceRegie.css", ".gs-tiles", tsx.match(/<Tile label=/g)!.length], ["src/components/StatisticsPartsRegie.css", ".stats-workflow-funnel", 8]] as const) {
      const css = read(file);
      expect(last(bodies(css, selector)), selector).not.toMatch(/auto-fit|auto-fill/);
      const counts = [columns(last(bodies(css, selector))), columns(last(bodies(css, selector, "(max-width: 1180px)"))), columns(last(bodies(css, selector, "(max-width: 780px)")))];
      for (const count of counts) {
        expect(Number.isInteger(count) && count > 0, `${selector} ${counts.join("/")}`).toBe(true);
        expect(tiles % count, `${selector}: ${tiles} tiles on ${count} columns`).toBe(0);
      }
    }
    expect(tsx.match(/<Tile label=/g)).toHaveLength(6);
  });

  it("draws the encode chart for 7, 14 or 30 days, keeps focus rings visible and never scrolls a section", () => {
    const css = read("src/components/StatisticsPartsRegie.css");
    const trend = last(bodies(css, ".stats-trend"));
    expect(trend).toMatch(/grid-auto-flow:\s*column;[^}]*grid-auto-columns:\s*minmax\(0, ?1fr\)/);
    expect(trend).not.toMatch(/repeat\(14/);
    // A section clips (no scroll container, so no inner scrollbar) and leaves room for the focus ring of a control at its edge.
    const panel = last(bodies(css, ".stats-panel"));
    expect(panel).toMatch(/overflow:\s*clip/);
    expect(panel).toMatch(/overflow-clip-margin:\s*var\(--ds-space-1\)/);
    expect(css).not.toMatch(/\.stats-panel[^{,]*\{[^}]*overflow:\s*(?:hidden|auto)/);
    // The evidence section is short: it is not deferred behind a 760 px placeholder.
    expect(css).not.toMatch(/\.stats-sections > \.stats-panel--evidence/);
  });

  it("draws the freed space over the full width and an unmeasured day as a baseline, never as a bar", () => {
    const css = read("src/components/StatisticsPartsRegie.css");
    expect(last(bodies(css, ".stats-gain"))).toMatch(/grid-column:\s*1 \/ -1/);
    // Hybride v3: the rest is a quiet raised fill in the text colour; what came free is marked by an emerald edge and
    // stands on the canvas, never filled.
    expect(last(bodies(css, ".stats-gain__rest"))).toMatch(/background:\s*var\(--ds-raised\);[^}]*color:\s*var\(--ds-text\)/);
    expect(last(bodies(css, ".stats-gain__free"))).toMatch(/border-left:\s*2px solid var\(--ds-accent\)/);
    expect(last(bodies(css, ".stats-gain__free"))).not.toMatch(/background:(?!\s*var\(--ds-canvas\);)/);
    // Each day is a button over the full height of the chart, so a low day is as easy to hit as a high one.
    expect(last(bodies(css, ".stats-day"))).toMatch(/height:\s*100%/);
    expect(last(bodies(css, ".stats-day--unmeasured::after"))).toMatch(/height:\s*0;[^}]*border-top:\s*2px dashed/);
    // Geschiedenis: the outline is the source and the fill what is left of it, on the same line.
    const history = read("src/components/LedgerWorkspaceRegie.css");
    expect(last(bodies(history, ".gs-measure"))).toMatch(/border:\s*1px solid var\(--ds-text-subtle\)/);
    expect(last(bodies(history, ".gs-measure__fill"))).toMatch(/height:\s*100%;[^}]*background:\s*var\(--ds-text-subtle\)/);
  });

  it("lays the sections of Inzichten out in two columns on a wide screen and one below", () => {
    const css = read("src/components/StatisticsPartsRegie.css");
    expect(last(bodies(css, ".stats-sections"))).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(last(bodies(css, ".stats-sections", "(min-width: 1181px)"))).toMatch(/grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
    // The funnel and the deeper details take the full width.
    expect(bodies(css, ".stats-sections > .stats-panel--workflow").join(" ")).toMatch(/grid-column:\s*1 \/ -1/);
    expect(bodies(css, ".stats-sections > .stats-disclosure").join(" ")).toMatch(/grid-column:\s*1 \/ -1/);
  });

  it("lays the four counters of a series out four across or two by two, never three and an orphan", () => {
    const css = read("src/components/LibraryWorkspaceRegie.css");
    const rule = last(bodies(css, ".bib-drawer .bib-detail .detail-panel--series .series-stats"));
    // Behaviour, not the expression: the row has a fixed number of tracks and every counter spans a whole
    // number of them, so a row holds tracks / span counters at any width. The span changes at one width of
    // the row itself (a container query), never gradually.
    const panel = ".bib-drawer .bib-detail .detail-panel--series";
    expect(rule).not.toMatch(/auto-fit|auto-fill|clamp\(/);
    expect(rule).toMatch(/container-type:\s*inline-size/);
    const tracks = Number(/grid-template-columns:\s*repeat\((\d+), minmax\(0, 1fr\)\)/.exec(rule)?.[1]);
    const narrowSpan = Number(/grid-column:\s*span (\d+)/.exec(last(bodies(css, `${panel} .series-stats__card`)))?.[1]);
    const query = /@container \(min-width: (\d+)px\)\s*\{([^{}]*\{[^{}]*\})\s*\}/.exec(css);
    expect(query?.[2]).toContain(`${panel} .series-stats__card`);
    const threshold = Number(query?.[1]);
    const wideSpan = Number(/grid-column:\s*span (\d+)/.exec(query?.[2] ?? "")?.[1]);
    const perRow = (width: number) => tracks / (width >= threshold ? wideSpan : narrowSpan);
    const seen = new Set<number>();
    for (let width = 200; width <= 900; width += 0.01) seen.add(perRow(width));
    // Also right around the threshold, where the former expression had a window with three columns.
    for (const width of [threshold - 0.2, threshold - 0.13, threshold - 0.04, threshold - 0.001, threshold, threshold + 0.001]) seen.add(perRow(width));
    expect([...seen].sort()).toEqual([2, 4]);
    expect(perRow(threshold - 1)).toBe(2);
    expect(perRow(threshold)).toBe(4);
    // Four across starts where four tiles of 112 px and three gaps fit.
    const gap = Number(/--ds-space-2:\s*(\d+)px/.exec(read("src/design/tokens.css"))?.[1]);
    expect(rule).toMatch(/gap:\s*var\(--ds-space-2\)/);
    expect(threshold).toBe(4 * 112 + 3 * gap);
    expect(read("src/components/SeriesDetail.tsx").match(/className="series-stats__card"/g)).toHaveLength(4);
    // The fourth counter is "Onbekend": the unknown tone, not the accent of what runs now.
    expect(last(bodies(read("src/components/MediaDetailRegie.css"), ".detail-panel--series .series-stats__card:nth-child(4) strong"))).toMatch(/color:\s*var\(--ds-unknown\)/);
  });
});

describe("afwerking slice 1: page frame", () => {
  it("centres every page in one column of at most --ds-page-max and lines the top bar up with it", () => {
    expect(read("src/design/tokens.css")).toMatch(/--ds-page-max:\s*1600px;/);
    const shell = read("src/components/shell.css");
    const wide = "(min-width: 1181px)";
    // The dashboard stays the full-width scroll container (its scrollbar at the window edge); its padding makes the
    // column. Below 1181 px the column is narrower than the token anyway, so the existing gutters stay.
    expect(last(bodies(shell, ".app-shell main.dashboard", wide))).toMatch(/padding-inline:\s*max\(var\(--ds-space-6\), calc\(\(100% - var\(--ds-page-max\)\) \/ 2\)\)/);
    expect(bodies(shell, ".app-shell main.dashboard")).toEqual([]);
    // The bar keeps its full width; its content starts and ends where the column does, the sign-out button included.
    expect(last(bodies(shell, ".rk-top", wide))).toMatch(/padding-left:\s*max\(var\(--ds-space-5\), calc\(\(100% - var\(--ds-page-max\)\) \/ 2\)\)/);
    expect(last(bodies(shell, ".rk-top", wide))).toMatch(/padding-right:\s*max\(/);
    expect(last(bodies(shell, ".auth-logout", wide))).toMatch(/right:\s*max\(var\(--ds-space-4\), calc\(\(100% - var\(--ds-page-max\)\) \/ 2\)\)/);
    // The frame rules and the Uitleg summary use tokens only, no literal lengths.
    for (const selector of [".app-shell main.dashboard", ".rk-top", ".auth-logout"]) expect(last(bodies(shell, selector, wide)), selector).not.toMatch(/\d+px/);
    expect(bodies(read("src/components/ui/ui.css"), ".ds-section-header__more > summary").join(" ")).not.toMatch(/\d+px/);
    // No route keeps a width cap of its own next to the frame.
    const legacy = read("src/global.css");
    expect(legacy).not.toMatch(/max-width:\s*1[0-9]{3}px;/);
  });
});

describe("afwerking slice 6: seasons and recent events", () => {
  // The season rows of a series gave way to a shelf per season (De plank, task 6); task 11 removed their styles.

  it("draws the recent-event groups with the fold marker and without the native one", () => {
    const css = read("src/components/SettingsWorkspaceRegie.css");
    expect(last(bodies(css, ".ins-recent__group > summary"))).toMatch(/list-style:\s*none/);
    // One marker for every fold-out of the app: it turns when the group opens.
    const ui = read("src/components/ui/ui.css");
    expect(ui).toMatch(/\.app-shell summary::before \{[^}]*rotate\(-45deg\)/);
    expect(ui).toMatch(/\.app-shell details\[open\] > summary::before \{[^}]*rotate\(45deg\)/);
    expect(ui).toMatch(/\.app-shell summary::-webkit-details-marker \{ display: none; \}/);
  });
  it("draws a recommended decision under a title in the calmer amber, not in the red of a required one", () => {
    const body = bodies(read("src/components/QualityWorkspaceRegie.css"), ".kw-next .ds-tag--warning").join(";");
    // Mixed with the text colour so it stays readable as small text in the light and high-contrast themes too.
    expect(body).toMatch(/color:\s*color-mix\(in srgb,\s*var\(--ds-amber\)\s*60%,\s*var\(--ds-text\)\)/);
    expect(body).not.toMatch(/--ds-danger|--ds-warning/);
  });

  it("draws decision tags and the split as quiet text buttons with a focus ring, and keeps the shelf caption's tags in a row", () => {
    const css = read("src/components/QualityWorkspaceRegie.css");
    // Two classes and the element, so the legacy `.dashboard button` rule loaded later does not win.
    const reset = bodies(css, ".kw :is(.kw-next, .kw-split) button").join(";");
    expect(reset).toMatch(/all:\s*unset/);
    expect(reset).toMatch(/cursor:\s*pointer/);
    expect(bodies(css, ".kw :is(.kw-next, .kw-split) button:focus-visible").join(";")).toMatch(/box-shadow:\s*var\(--ds-focus\)/);
    // Only the explanation takes the full width under the shelf; the tags inside it no longer do.
    expect(bodies(css, ".kw-shelf__caption span")).toEqual([]);
    expect(bodies(css, ".kw-shelf__caption > span").join(";")).toMatch(/flex:\s*1 0 100%/);
  });

  it("lets a long decision tag wrap inside its poster card instead of running over the edge", () => {
    const css = read("src/components/QualityWorkspaceRegie.css");
    expect(bodies(css, ".kw-next .ds-tag").join(";")).toMatch(/white-space:\s*normal[^}]*height:\s*auto/);
    // A flex item does not shrink below its content without this.
    expect(bodies(css, ".kw :is(.kw-next, .kw-split) button").join(";")).toMatch(/min-width:\s*0/);
  });
});
