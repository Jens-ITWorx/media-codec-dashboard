import { describe, expect, it } from "vitest";

import { baseCss, globalCss, PART_SHEETS, part, partsCss } from "./globalStylesheet";

describe("global stylesheet token ownership", () => {
  it("keeps one root block in the legacy base, with the two layout variables; the tokens own the colour scheme", () => {
    const roots = [...globalCss.matchAll(/^:root\s*\{([\s\S]*?)^\}/gm)].map((match) => match[1]!);
    expect(roots).toHaveLength(1);
    expect(globalCss).not.toContain("color-scheme");
    expect(roots[0]).toContain("font-family: var(--ds-font);");
    // Slice 9: the `--mf-*` aliases and the palette of the old light theme are gone; nothing read them any more.
    expect([...roots[0]!.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1])).toEqual(["--mf-sidebar-width", "--mf-topbar-height"]);
    expect(baseCss).not.toMatch(/--accent:|--mf-canvas|--text-muted|--workspace-copy/);
  });

  it("does not declare root variables in the part stylesheets", () => {
    // Colour, type and shape come from the design tokens; a part may only set a variable on its own block.
    for (const name of PART_SHEETS) {
      expect(part(name), name).not.toMatch(/^:root\s*\{/m);
      expect(part(name), name).not.toMatch(/^html\s*\{/m);
    }
  });

  it("leaves the library posters without any motion to reduce", () => {
    // Regiekamer slice 6: the old poster zoomed on hover and needed a reduced-motion rule per media condition.
    // The new card does not move at all, so the rule and its two exceptions are gone together.
    // scroll-contract.test.ts asserts that LibraryWorkspaceRegie.css has no animation or transition.
    expect(partsCss).not.toContain(".media-poster");
    expect(partsCss).not.toMatch(/prefers-reduced-motion: reduce\) \{\s*\}/);
    expect(baseCss).not.toContain(".media-poster");
  });

  it("uses the design tokens for every colour in the legacy base", () => {
    expect(baseCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(baseCss).not.toMatch(/var\(--mf-(?!sidebar-width|topbar-height)/);
  });
});
