// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { baseCss, globalCss, part, partsCss } from "./globalStylesheet";

declare const process: { cwd(): string };

// Regiekamer slice 9: the layers of global.css are resolved into the part stylesheets; the page shell stays in the base.
const sharedCss = part("SharedPartsRegie");
const processingCss = part("ProcessingPartsRegie");
const libraryCss = readFileSync(resolve(process.cwd(), "src/components/LibraryWorkspace.css"), "utf8");
const libraryRegieCss = readFileSync(resolve(process.cwd(), "src/components/LibraryWorkspaceRegie.css"), "utf8");
const librarySource = readFileSync(resolve(process.cwd(), "src/components/LibraryWorkspace.tsx"), "utf8");
const historyCss = readFileSync(resolve(process.cwd(), "src/components/LedgerWorkspaceRegie.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("desktop scroll contract", () => {
  it("gives mobile processing tabs a 44px touch target without changing desktop tabs", () => {
    expect(sharedCss).toMatch(/@media\s*\(max-width:\s*780px\)\s*\{\s*\.app-shell \.detail-tab, \.detail-tab\s*\{\s*min-height:\s*var\(--ds-tap-target\)/);
    // Outside the phone breakpoint the tabs keep their desktop height.
    expect(sharedCss).toMatch(/\.app-shell \.detail-tab, \.detail-tab\s*\{[^}]*min-height:\s*32px/);
  });

  it("keeps the dashboard grid shrinkable on narrow mobile viewports", () => {
    expect(globalCss).toMatch(
      /\.dashboard\s*\{[^}]*grid-template-columns:\s*minmax\(0,1fr\);/,
    );
  });

  it("keeps every dashboard route as the single vertical scroll owner", () => {
    expect(globalCss).toMatch(/@media \(min-width: 781px\)\s*\{[\s\S]*?\.dashboard\s*\{[\s\S]*?overflow-y:\s*auto\s*!important;/);
    expect(baseCss + partsCss).not.toMatch(
      /\.dashboard--(?:quality|processing|settings|statistics)[^{}]*\{[^}]*overflow:\s*visible/,
    );
  });

  it("gives the library list natural height inside the dashboard scroll", () => {
    // Regiekamer slice 6: the grid and the rows have no height or scroll of their own; the dashboard scrolls them.
    const outsideMedia = libraryRegieCss.slice(0, libraryRegieCss.indexOf("@media"));
    for (const block of ["bib", "bib-main", "bib-list", "bib-browser", "bib-grid"]) {
      const rule = outsideMedia.match(new RegExp(`\\.${block}\\s*\\{[^}]*\\}`))?.[0] ?? "";
      expect(rule).not.toBe("");
      expect(rule).not.toMatch(/overflow|max-height|(?<![-\w])height:/);
    }
  });

  it("keeps the library detail unclipped in the block under the list", () => {
    // The detail panel itself never scrolls or clips, beside the list or in the drawer.
    expect(libraryRegieCss).toMatch(/\.bib-drawer \.bib-detail \.detail-panel\s*\{[^}]*height:\s*auto;[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/);
    // The rules for the parts inside the detail hold in both places: in the dashboard and in the drawer. Slice 9
    // took their !important away; their doubled classes keep them above the rules of the detail itself.
    expect(libraryCss).toMatch(/:is\(\.dashboard\.dashboard--library, \.bib-drawer\.bib-drawer\) \.library-workspace__media-detail\s*\{[^}]*overflow:\s*visible;/);
    expect(libraryCss).toMatch(/:is\(\.dashboard\.dashboard--library, \.bib-drawer\.bib-drawer\) \.detail-panel--series \.episode-list--scrollable\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/);
    expect(libraryCss.replace(/\/\*[\s\S]*?\*\//g, "")).not.toContain("!important");
    // De plank: no column beside the page any more; the body holds the page alone.
    const shell = readFileSync(resolve(process.cwd(), "src/components/shell.css"), "utf8");
    expect(shell).not.toMatch(/inspector/);
    expect(shell).toMatch(/\.rk-body\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/);
    // De plank: only the block under the shelves (and under the seasons of a series) stays in view; nothing else sticks.
    expect(libraryRegieCss).not.toMatch(/overflow-y:\s*auto/);
    const sticky = [...libraryRegieCss.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^}]*position:\s*sticky/g)].map((match) => match[1]!.trim());
    // The empty prompt under the shelves stays in the flow and never covers them. On the shelves the open block stands
    // in the flow under the chosen shelf; only covers and the list keep it in view. Without a chosen title there
    // is no column beside them: the covers and the list take the whole width. Inside the sheet of a phone its close
    // button stays on top.
    expect(sticky).toEqual([".bib-pick--stick", ".bib-detail .series-pick--open", ".bib-pick--stick .bib-pick__top"]);
    // Kwaliteit: only the dossier block under the list sticks, and only while a title or file is chosen; under the
    // shelf only on a phone, where the shelf alone fills the view.
    const qualityRegieCss = readFileSync(resolve(process.cwd(), "src/components/QualityWorkspaceRegie.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect([...qualityRegieCss.matchAll(/([^{}]+)\{[^}]*position:\s*sticky/g)].map((match) => match[1]!.trim())).toEqual([".kw-block--open", ".kw-cols:not(.kw-cols--single) > .kw-block", ".kw-onder > .kw-block--open"]);
    expect(qualityRegieCss).toMatch(/@media \(max-width: 780px\)\s*\{[^@]*\.kw-block--open\s*\{\s*bottom:\s*calc\(58px \+ env\(safe-area-inset-bottom, 0px\)\);/);
    // On a phone the page itself scrolls: body and #root clip sideways instead of hiding, so they are no scroll
    // container that never scrolls and the chosen block can stick to the view.
    const globalCss = readFileSync(resolve(process.cwd(), "src/global.css"), "utf8");
    const phoneRoot = globalCss.match(/@media \(max-width: 780px\)\s*\{([^@]*)\}/g)?.join("\n") ?? "";
    expect(phoneRoot).toMatch(/(?<![\w-])html\s*\{[^}]*overflow-x:\s*hidden;[^}]*overflow-y:\s*auto;/);
    expect(phoneRoot).toMatch(/body, #root\s*\{[^}]*overflow-x:\s*clip;[^}]*overflow-y:\s*visible;/);
    expect(phoneRoot).not.toMatch(/html, body, #root\s*\{[^}]*overflow/);
    expect(libraryRegieCss).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{\s*html:not\(\[data-motion="reduced"\]\) \.bib-card__poster\s*\{[^}]*transition:\s*transform/);
    // The series counters wrap by themselves, four across or two by two (afwerking-contract.test.ts): the column
    // count follows the width of the detail, never the width of the window.
    const seriesStats = libraryRegieCss.match(/\.bib-drawer \.bib-detail \.detail-panel--series \.series-stats\s*\{[^}]*\}/)?.[0] ?? "";
    expect(seriesStats).toMatch(/container-type:\s*inline-size/);
    // The switch is a container query on the row, not a media query on the window.
    expect(libraryRegieCss).toMatch(/@container \(min-width: \d+px\)\s*\{\s*\.bib-drawer \.bib-detail \.detail-panel--series \.series-stats__card\s*\{/);
    const mediaBlocks = [...libraryRegieCss.matchAll(/@media[^{]*\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g)].map((match) => match[0]);
    expect(mediaBlocks.length).toBeGreaterThan(0);
    expect(mediaBlocks.filter((block) => block.includes(".series-stats"))).toEqual([]);
  });

  it("opens the refinements on their own line after the other filter controls", () => {
    expect(libraryRegieCss).toMatch(/\.bib-refine\[open\]\s*\{[^}]*flex:\s*1 0 100%;[^}]*order:\s*1;/);
  });

  it("gives the small library controls a full tap target on a phone", () => {
    const phone = libraryRegieCss.slice(libraryRegieCss.indexOf("@media (max-width: 780px)"));
    expect(phone).toMatch(/\.bib-filters \.bib-chip--short\s*\{[^}]*min-width:\s*var\(--ds-tap-target\);/);
    expect(phone).toMatch(/\.bib-filters \.bib-chip,[^{]*\{[^}]*min-height:\s*var\(--ds-tap-target\);/);
  });

  it("opens the chosen library title in the block under the list in every view and restores focus", () => {
    // De plank: shelves, covers and the list share the block; there is no inspector or drawer for the library.
    expect(librarySource).toContain("const pickShown = drawerOpen && chosen;");
    expect(librarySource).toContain("useEscapeClose(pickShown, closePick, pickRef);");
    expect(librarySource).toContain("opener.focus()");
    expect(librarySource).not.toMatch(/Inspector|DialogDrawer/);
    expect(librarySource).not.toContain("Terug naar lijst");
  });

  it("keeps the poster grid at five, five and three per row without page-level overflow", () => {
    // Hybride v3: five roomy posters per row on wide screens.
    expect(libraryRegieCss).toMatch(/\.bib-grid\s*\{[^}]*--bib-cols:\s*5;[^}]*min-width:\s*0;[^}]*grid-template-columns:\s*repeat\(auto-fill,/);
    expect(libraryRegieCss).toMatch(/@media \(max-width: 1180px\)\s*\{\s*\.bib-grid\s*\{\s*grid-template-columns:\s*repeat\(5, minmax\(0, 1fr\)\);/);
    expect(libraryRegieCss).toMatch(/@media \(max-width: 780px\)\s*\{\s*\.bib-grid\s*\{\s*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\);/);
    expect(libraryRegieCss).toMatch(/\.bib-card__line\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/);
    // The compact-density preference keeps a denser grid at every width.
    expect([...libraryRegieCss.matchAll(/html\[data-density="compact"\] \.bib-grid/g)]).toHaveLength(3);
    expect(libraryRegieCss).not.toContain("100vw");
  });

  it("lets the history list scroll with the page and never sticks its filters over the rows", () => {
    // Regiekamer slice 7: the former sticky ledger filters are gone; the dashboard is the only scroll owner.
    const outsideMedia = historyCss.slice(0, historyCss.indexOf("@media"));
    for (const block of ["gs-filters", "gs-filters__row", "gs-attempts", "gs-tiles"]) {
      const rule = outsideMedia.match(new RegExp(`\\.${block}\\s*\\{[^}]*\\}`))?.[0] ?? "";
      expect(rule).not.toBe("");
      expect(rule).not.toMatch(/position|overflow|max-height|(?<![-\w])height:/);
    }
    expect(historyCss).not.toMatch(/position:\s*sticky/);
    // Only the segment rows scroll sideways, inside their own box.
    expect([...historyCss.matchAll(/overflow(?:-x|-y)?:\s*(?:auto|scroll|hidden)/g)]).toHaveLength(1);
    expect(historyCss).toMatch(/\.gs-seg\s*\{[^}]*max-width:\s*100%;[^}]*overflow-x:\s*auto;/);
  });

  it("wraps long history text and keeps the phone rows to title with outcome, then the explanation", () => {
    expect(historyCss).toMatch(/\.gs-cell\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/);
    expect(historyCss).toMatch(/\.gs \.ds-rows \.ds-tag\s*\{[^}]*white-space:\s*normal;/);
    // Hidden filters take as many columns as fit. Afwerking slice 4: the six key figures have 6, 3 or 2 columns, so a
    // row is always full (afwerking-contract.test.ts); each column may shrink, so they never widen the page.
    expect(historyCss).toMatch(/\.gs-tiles\s*\{[^}]*grid-template-columns:\s*repeat\(6, minmax\(0, 1fr\)\);/);
    expect(historyCss).toMatch(/\.gs-more__grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit, minmax\(180px, 1fr\)\);/);
    const phone = historyCss.slice(historyCss.indexOf("@media (max-width: 780px)"));
    expect(phone).toMatch(/\.gs \.ds-rows__cell:first-child\s*\{[^}]*flex:\s*1 1 50%;/);
    expect(phone).toMatch(/\.gs \.ds-rows__cell:nth-child\(3\)\s*\{\s*flex:\s*1 0 100%;/);
    expect(phone).toMatch(/\.gs \.ds-rows__select,[^{]*\{\s*min-height:\s*var\(--ds-tap-target\);/);
    expect(phone).toMatch(/\.dashboard \.gs-tabs a, \.gs \.gs-seg button,[^{]*\{\s*min-height:\s*var\(--ds-tap-target\);/);
  });

  it("draws the focus ring of a history segment inside the button, where the scrolling box cannot clip it", () => {
    // `.gs-seg` scrolls sideways, which clips on both axes: an outset ring would be cut off.
    const focus = historyCss.match(/\.gs \.gs-seg button:focus-visible\s*\{[^}]*\}/)?.[0] ?? "";
    expect(focus).toMatch(/outline:\s*none;\s*box-shadow:\s*inset 0 0 0 3px var\(--ds-accent\);/);
    expect(focus).not.toContain("--ds-focus");
    // It follows the rule of the chosen segment, so a focused chosen segment shows the ring and not only its underline.
    expect(historyCss.indexOf(focus)).toBeGreaterThan(historyCss.indexOf('.gs .gs-seg button[aria-pressed="true"]'));
  });

  it("shows all six outcome segments on a phone and stacks the two dates of a custom period", () => {
    const phone = historyCss.slice(historyCss.indexOf("@media (max-width: 780px)"));
    // Wrapping instead of scrolling sideways: no outcome hides beyond the edge. Only on a phone, only the outcome group.
    expect(phone).toMatch(/\.gs-filters \.gs-seg\s*\{[^}]*flex-wrap:\s*wrap;/);
    expect(historyCss.slice(0, historyCss.indexOf("@media"))).not.toMatch(/\.gs-seg\s*\{[^}]*flex-wrap/);
    expect(phone).toMatch(/\.gs \.gs-seg button,[^{]*\{\s*min-height:\s*var\(--ds-tap-target\);/);
    // The wider rule of this file would otherwise keep two date columns where LedgerPeriodFilter.css asks for one.
    expect(phone).toMatch(/\.gs-filters \.ledger-period__dates\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/);
  });

  it("gives the choices of Alle pogingen the width their text needs on a phone", () => {
    // Two fields shared a row of 375 px and cut off "Alle foutcategorieën". A field with a choice list now asks for
    // 220 px, so it takes a row of its own on a phone; the date fields may still sit side by side.
    const phone = historyCss.slice(historyCss.indexOf("@media (max-width: 780px)"));
    expect(phone).toMatch(/\.gs-filters--attempts \.gs-field:has\(select\)\s*\{\s*flex:\s*1 1 220px;\s*\}/);
    expect(historyCss.slice(0, historyCss.indexOf("@media"))).not.toMatch(/\.gs-filters--attempts \.gs-field:has/);
    // Nothing is cut off by the field itself.
    expect(historyCss).not.toMatch(/\.gs-field[^{]*select[^{]*\{[^}]*(?:text-overflow|max-width:\s*\d)/);
  });

  it("removes collapsed disclosure content from the scroll layout", () => {
    expect(processingCss).toMatch(/\.processing-submission:not\(\[open\]\)\s*>\s*:not\(summary\),[^{]*\{\s*display:\s*none;/);
  });

  it("stacks mobile quality evidence below the filename instead of clipping it", () => {
    // Regiekamer slice 5: the file rows are DataRows cells; on a phone every cell after the first drops below it, and text and labels wrap.
    const qualityCss = readFileSync(resolve(process.cwd(), "src/components/QualityWorkspaceRegie.css"), "utf8");
    const rowsCss = readFileSync(resolve(process.cwd(), "src/components/ui/ui.css"), "utf8");
    expect(rowsCss).toMatch(/@media \(max-width: 780px\)\s*\{[\s\S]*?\.ds-rows__cell:first-child\s*\{\s*flex:\s*1 0 100%;/);
    expect(qualityCss).toMatch(/\.kw-cell\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/);
    expect(qualityCss).toMatch(/\.kw \.ds-rows \.ds-tag\s*\{[^}]*white-space:\s*normal;/);
    expect(qualityCss).not.toMatch(/animation|transition/);
  });

  it("keeps refined queue rows shrinkable on mobile and stops their progress motion for reduced motion", () => {
    // Regiekamer slice 4: the queue rows are DataRows cells; their text may shrink and wrap, and nothing in them moves.
    const regieCss = readFileSync(resolve(process.cwd(), "src/components/ProcessingWorkspaceRegie.css"), "utf8");
    expect(regieCss).toMatch(/\.pw-cell\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/);
    expect(regieCss).toMatch(/\.pw-queue-row\s*\{[^}]*width:\s*100%;/);
    expect(regieCss).not.toMatch(/animation|transition/);
    // Slice 9: the per-screen rule for reduced motion is covered by the one in the base, which stops every animation.
    expect(globalCss).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{\s*animation-duration:\s*\.01ms\s*!important;\s*animation-iteration-count:\s*1\s*!important;/);
  });

  it("keeps the signature flow container-relative and removes horizontal workflow strips on mobile", () => {
    // The queue stream that is left moves relative to its own track; FidelityFlow and its keyframes are gone (slice 9).
    expect(processingCss).toMatch(/@keyframes processing-queue-stream\s*\{\s*from\s*\{\s*left:\s*-14px;\s*\}\s*to\s*\{\s*left:\s*calc\(100% \+ 14px\);\s*\}/);
    expect(baseCss + partsCss).not.toContain("fidelity");
    expect(baseCss + partsCss).not.toContain("100vw - 330px");
    // Instellingen (slice 8): on the phone the list of groups is one column above the chosen group, and nothing scrolls sideways.
    const settingsCss = readFileSync(resolve(process.cwd(), "src/components/SettingsWorkspaceRegie.css"), "utf8");
    const settingsPhone = settingsCss.slice(settingsCss.indexOf("@media (max-width: 780px)"));
    expect(settingsPhone).toMatch(/\.ins-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/);
    expect(settingsPhone).toMatch(/\.ins-nav, \.ins-panel, \.ins-about\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*auto;/);
    expect(settingsCss).toMatch(/\.ins \.ins-nav__item\s*\{[^}]*min-height:\s*var\(--ds-tap-target\);/);
    expect(settingsCss).toMatch(/\.ins-group\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
    // A followed anchor must not end under the fixed top bar; the console's anchor sits below its group title and leaves room for it.
    expect(settingsCss).toMatch(/\.ins-group, \.ins-sec\s*\{\s*scroll-margin-top:\s*calc\(var\(--mf-topbar-height\) \+ var\(--ds-space-3\)\);/);
    expect(settingsCss).toMatch(/\.ins-fold--gate\s*\{\s*scroll-margin-top:\s*calc\(var\(--mf-topbar-height\) \+ var\(--ds-space-3\) \+ 5rem\);/);
    // An alert inside the panel never keeps a legacy light background under the light text of the system.
    expect(settingsCss).toMatch(/\.ins-panel \[role="alert"\]\s*\{[^}]*background:\s*none;/);
    expect(settingsCss).not.toMatch(/overflow-x:\s*(?:auto|scroll)|white-space:\s*nowrap;[^}]*min-width:\s*\d{3,}px|position:\s*(?:sticky|fixed)|animation|transition|100vw/);
    // The quality workflow board no longer exists; its rules were removed as dead CSS.
    expect(baseCss + partsCss).not.toContain("quality-workflow-board");
    expect(baseCss + partsCss).not.toContain("settings-task-nav");
  });

  it("keeps the remaining animations off for reduced-motion users", () => {
    // Only live indicators, progress and the skeleton shimmer move at all (designSystemBudget.test.ts); the base
    // stops them under the system setting and under the preference in Instellingen.
    expect(globalCss).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{\s*animation-duration:\s*\.01ms\s*!important;/);
    expect(globalCss).toMatch(/html\[data-motion="reduced"\] \*,[^{]*\{[^}]*animation-duration:\s*\.01ms\s*!important;/);
    // Slice 9: FidelityFlow had no importer and is gone with its particles; the recent imports no longer arrive.
    expect(baseCss + partsCss).not.toContain("fidelity-flow");
    expect(partsCss).not.toContain("signature-row-arrive");
  });
});

describe("drawer and phone detail contract (slice 9 review)", () => {
  const tokensCss = readFileSync(resolve(process.cwd(), "src/design/tokens.css"), "utf8");

  it("dims the page behind a drawer with a translucent scrim, not an opaque surface", () => {
    const scrim = /--ds-scrim:\s*rgba\(\s*\d+,\s*\d+,\s*\d+,\s*(0?\.\d+)\s*\)/.exec(tokensCss);
    expect(scrim).not.toBeNull();
    expect(Number(scrim![1])).toBeLessThan(0.8);
    expect(sharedCss).toMatch(/\.dialog-drawer-backdrop\s*\{[^}]*background:\s*var\(--ds-scrim\)/);
  });

  // The episode rows of a series are a shelf per season since De plank (task 6); their phone rule went in task 11.
});

describe("review contract of the resolved layers (slice 9)", () => {
  const qualityCss = part("QualityPartsRegie");

  it("gives the pinned tab bar of a media detail an opaque ground", () => {
    expect(sharedCss).toMatch(/\.detail-panel--media \.detail-tabs\s*\{[^}]*position:\s*sticky[^}]*background:\s*var\(--ds-canvas\)/);
  });

  it("marks the chosen playback category without the focus outline", () => {
    const chosen = /\.playback-overview__categories button\[aria-pressed="true"\]\s*\{([^}]*)\}/.exec(qualityCss);
    expect(chosen).not.toBeNull();
    expect(chosen![1]).not.toMatch(/outline/);
    expect(chosen![1]).toMatch(/border-color:\s*var\(--ds-accent\)/);
  });

  it("keeps green for verified: a result without evidence is neutral", () => {
    expect(qualityCss).toMatch(/\.quality-status-chip--calm, \.quality-decision-badge--calm\s*\{\s*--decision-accent:\s*var\(--ds-unknown\)/);
    expect(qualityCss).not.toMatch(/--calm[^{}]*\{\s*--decision-accent:\s*var\(--ds-ok\)/);
  });
});
