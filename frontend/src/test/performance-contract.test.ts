import { describe, expect, it } from "vitest";

import { part, partsCss, readSource, withoutComments } from "./globalStylesheet";

const mainSource = readSource("src/main.tsx");
const historyCss = withoutComments(readSource("src/components/LedgerWorkspaceRegie.css"));
// Regiekamer slice 9: the former "performance" layer of global.css is resolved into the part stylesheets of the
// screens it defers: Kwaliteit, Inzichten and Verwerking.
const qualityCss = part("QualityPartsRegie");
const statisticsCss = part("StatisticsPartsRegie");
const processingCss = part("ProcessingPartsRegie");
const deferring = [qualityCss, statisticsCss, processingCss].join("\n");

describe("analytical rendering performance contract", () => {
  it("loads the parts after the legacy base, and the base after the tokens", () => {
    expect(mainSource.indexOf('import "./clarity.css"')).toBeGreaterThan(mainSource.indexOf('import "./global.css"'));
    expect(mainSource.indexOf('import "./global.css"')).toBeGreaterThan(mainSource.indexOf('import "./design/tokens.css"'));
    expect(mainSource.indexOf('import "./components/QualityPartsRegie.css"')).toBeGreaterThan(mainSource.indexOf('import "./clarity.css"'));
  });

  it("keeps first-viewport quality and statistics summaries eager", () => {
    expect(deferring).not.toMatch(/\.quality-live-strip[^,{]*[,{][^}]*content-visibility:\s*auto/);
    // Regiekamer slice 7: the hero is gone; the statement and the key figures now open Inzichten. They are styled in
    // LedgerWorkspaceRegie.css, so that file may not defer anything, and the parts may defer only the named later
    // sections of the workspace, never the workspace itself or all of its children.
    expect(historyCss).not.toMatch(/content-visibility|contain-intrinsic-size/);
    expect(partsCss).not.toMatch(/\.gs-(?:tiles|tile|statement|insights)[^,{]*[,{][^}]*content-visibility/);
    const deferred = [...deferring.matchAll(/([^{}]+)\{[^{}]*content-visibility:\s*auto[^{}]*\}/g)].flatMap((match) => match[1]!.split(",").map((selector) => selector.trim()));
    expect(deferred.length).toBeGreaterThan(0);
    expect(deferred.filter((selector) => /\.statistics-workspace(?:\s*>\s*\*)?$/.test(selector))).toEqual([]);
    expect(deferring).not.toMatch(/\.stats-live-ribbon[^,{]*[,{][^}]*content-visibility/);
  });

  it("defers heavy quality, statistics and processing surfaces", () => {
    // Regiekamer slice 5: the title and file lists are plain DataRows beside the dossier and are no longer deferred.
    expect(qualityCss).toMatch(/@supports \(content-visibility: auto\)\s*\{\s*\.dashboard--quality \.quality-filter-drawer,\s*\.dashboard--quality \.quality-pilot-builder,\s*\.dashboard--quality \.av1-health-workspace,\s*\.dashboard--quality \.ollama-reports\s*\{\s*content-visibility:\s*auto;\s*contain-intrinsic-size:\s*auto\s+\d+px;/);
    expect(statisticsCss).toMatch(/@supports \(content-visibility: auto\)\s*\{[^}]*\.stats-sections > \.stats-panel--quality-history,[^{]*\{\s*content-visibility:\s*auto;\s*contain-intrinsic-size:\s*auto\s+\d+px;/);
    // Slice 9: `.processing-history` had no markup left; the attention grid and the source timeline stay deferred.
    expect(processingCss).toMatch(/@supports \(content-visibility: auto\)\s*\{\s*\.dashboard--processing \.processing-attention-grid, \.dashboard--processing \.source-upgrade-timeline\s*\{\s*content-visibility:\s*auto;\s*contain-intrinsic-size:\s*auto\s+\d+px;/);
    expect(partsCss).not.toContain("processing-history");
  });

  it("uses smaller mobile intrinsic budgets without introducing viewport-width hacks", () => {
    // The phone budgets sit under the system phone breakpoint (the layer used 700px).
    for (const css of [qualityCss, statisticsCss, processingCss]) expect(css).toMatch(/@media \(max-width: 780px\)\s*\{\s*@supports \(content-visibility: auto\)\s*\{[\s\S]*?contain-intrinsic-size:\s*auto\s+\d+px;/);
    expect(deferring).not.toContain("100vw");
    expect(deferring).not.toContain("!important");
  });

  it("defers off-screen library cards and phone rows, with room for the selection outline", () => {
    const libraryCss = withoutComments(readSource("src/components/LibraryWorkspaceRegie.css"));
    expect(libraryCss).toMatch(/@supports \(content-visibility: auto\)\s*\{\s*\.bib-grid > \.bib-card\s*\{\s*content-visibility:\s*auto;\s*contain-intrinsic-size:\s*auto\s+\d+px;\s*overflow-clip-margin:\s*\d+px;/);
    expect(libraryCss).toMatch(/@media \(max-width: 780px\)\s*\{\s*\.bib-list \.ds-rows__row\s*\{\s*content-visibility:\s*auto;\s*contain-intrinsic-size:\s*auto\s+\d+px;/);
    // De plank: a shelf of films that is off screen is not drawn until it comes near.
    expect(libraryCss).toMatch(/@supports \(content-visibility: auto\)\s*\{[^@]*\.bib-shelf\s*\{\s*content-visibility:\s*auto;\s*contain-intrinsic-size:\s*auto 249px;/);
  });
});
