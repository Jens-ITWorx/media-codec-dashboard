// @ts-expect-error Vitest executes this source-contract test in Node.
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

// CSS contracts from the live audit of De plank (14 Dec 2026). jsdom does no layout, so these pin the rules that the
// controller checks by eye on the production build.
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8");
const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
const sheets: string[] = readdirSync(resolve(process.cwd(), "src"), { recursive: true }).map(String)
  .filter((name: string) => name.endsWith(".css"))
  .map((name: string) => `src/${name.split("\\").join("/")}`);
/** Every rule of a stylesheet as selector and body (nested @media blocks are flattened). */
const rulesOf = (css: string): { selector: string; body: string }[] =>
  [...withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1]!.trim(), body: match[2]! }));

describe("audit of De plank", () => {
  it("draws no decorative corner mark on a section", () => {
    const found: string[] = [];
    for (const path of sheets) {
      for (const rule of rulesOf(read(path))) {
        if (/\.ds-section(?![\w-])[^,]*::?(?:after|before)/.test(rule.selector)) found.push(`${path}: ${rule.selector}`);
      }
    }
    expect(found).toEqual([]);
  });
});

describe("audit of De plank: the block with the chosen title", () => {
  const css = withoutComments(read("src/components/LibraryWorkspaceRegie.css"));

  it("lets the block under a shelf stand in the flow: no sticking, no height cap, no scrollbar of its own", () => {
    for (const rule of rulesOf(css).filter((candidate) => /\.bib-pick(?:--open|--under)?(?![\w-])/.test(candidate.selector) && !/--stick/.test(candidate.selector))) {
      expect(rule.body, rule.selector).not.toMatch(/position:\s*sticky|max-height|overflow(?:-y)?:\s*(?:auto|scroll|hidden)/);
    }
    expect(css).toMatch(/\.bib-pick--stick\s*\{[^}]*position:\s*sticky/);
  });

  it("gives the detail poster a neutral placeholder with the title under the image", () => {
    const detail = withoutComments(read("src/components/MediaDetailRegie.css"));
    expect(detail).toMatch(/\.detail-poster__title\s*\{[^}]*position:\s*absolute/);
    expect(detail).toMatch(/\.detail-poster img\s*\{[^}]*position:\s*(?:absolute|relative);[^}]*z-index/);
  });
});

describe("Bibliotheek: the head of the page never lies over its content", () => {
  const css = withoutComments(read("src/components/LibraryWorkspaceRegie.css"));

  it("uses the header of every page, in the flow, so the sync message pushes the content down", () => {
    const placed = rulesOf(css).filter((rule) => /\.route-header/.test(rule.selector) && /position:|height:|top:/.test(rule.body.replace(/padding-top:/g, "")));
    expect(placed).toEqual([]);
    const header = withoutComments(read("src/components/RouteHeader.css"));
    const named = rulesOf(header).filter((rule) => /\.dashboard--library[^)]*\) \.route-header \.ds-page-header h1/.test(rule.selector));
    expect(named[0]!.body).toMatch(/position:\s*static/);
  });

  it("takes the list head out of the flow only when it shows nothing, a note included", () => {
    const lifted = rulesOf(css).filter((rule) => /\.bib-list__head:has\(/.test(rule.selector) && /position:\s*absolute/.test(rule.body));
    expect(lifted).toHaveLength(1);
    expect(lifted[0]!.selector).toContain(".bib-list__note");
  });
});

describe("audit of De plank: the sort control of Bibliotheek", () => {
  it("lets the sort select be as wide as its longest label, never capped in ch", () => {
    const css = withoutComments(read("src/components/LibraryWorkspaceRegie.css"));
    const sortRules = rulesOf(css).filter((rule) => /\.bib-sort\b[^,]*select/.test(rule.selector));
    expect(sortRules.length).toBeGreaterThan(0);
    for (const rule of sortRules) expect(rule.body, rule.selector).not.toMatch(/max-width:\s*\d+ch/);
    expect(css).toMatch(/\.bib-sort \.bib-field select\s*\{[^}]*width:\s*auto/);
    expect(css).toMatch(/\.bib-sort \.bib-field\s*\{[^}]*flex:\s*none/);
  });
});

describe("audit of De plank: Verwerking", () => {
  it("gives the raw file name the width of the task and lets it break only where the markup allows", () => {
    const css = withoutComments(read("src/components/ProcessingWorkspaceRegie.css"));
    for (const rule of rulesOf(css).filter((candidate) => /\.pw-now__file/.test(candidate.selector))) {
      expect(rule.body, rule.selector).not.toMatch(/max-width:\s*\d+ch|overflow-wrap:\s*anywhere|word-break:\s*break-all/);
    }
  });
});
