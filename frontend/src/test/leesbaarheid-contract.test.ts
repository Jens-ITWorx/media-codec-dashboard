// @ts-expect-error Vitest executes this source-contract test in Node.
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

// Readability round (20 Nov 2026, "de leesbaarheid etc kan nog wel beter"). jsdom does not lay out or load fonts, so
// what the tokens and stylesheets must keep saying is asserted on their source.
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
const componentSheets: string[] = readdirSync(resolve(process.cwd(), "src/components"), { recursive: true }).map(String).filter((name: string) => name.endsWith(".css")).map((name: string) => `src/components/${name.split("\\").join("/")}`).sort();
const allSheets = ["src/global.css", "src/clarity.css", ...componentSheets];
const tokens = read("src/design/tokens.css");
const rootTokens = tokens.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
const token = (name: string): string => rootTokens.match(new RegExp(`--ds-${name}:\\s*([^;]+);`))?.[1]?.trim() ?? "";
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
/** The declarations of every rule whose selector list holds exactly this selector (any media query). */
const bodies = (css: string, selector: string): string[] => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter((match) => selectorList(match[1]!).includes(selector))
  .map((match) => match[2]!);

/** A literal CSS length in pixels (rem counts as 16 px); null for anything relative or a variable. */
function pixels(value: string): number | null {
  const match = value.trim().match(/^(\d*\.?\d+)(px|rem)$/);
  if (!match) return null;
  return Number(match[1]) * (match[2] === "rem" ? 16 : 1);
}

describe("readability: type scale", () => {
  it("raises the small end of the type scale by one step", () => {
    expect(token("text-xs")).toBe("13px");
    expect(token("text-sm")).toBe("14px");
    expect(token("text-base")).toBe("16px");
    expect(token("text-md")).toBe("17px");
    expect(token("text-lg")).toBe("21px");
    expect(token("text-xl")).toBe("28px");
  });

  it("keeps every literal font size at or above the 13 px floor", () => {
    // Sizes come from the tokens; where a literal remains (legacy rules, clamp and max), its smallest value is 13 px.
    for (const path of allSheets) {
      const css = read(path);
      for (const match of css.matchAll(/(?<![\w-])font-size:\s*([^;}]+)/g)) {
        const value = match[1]!.trim();
        const literals = [...value.matchAll(/(\d*\.?\d+(?:px|rem))(?![\w])/g)].map((size) => pixels(size[1]!)!);
        if (/^(?:max|clamp)\(/.test(value)) {
          // The first argument of max() and clamp() is the floor; a max() that starts with a token is the token floor.
          const first = value.replace(/^(?:max|clamp)\(/, "").split(",")[0]!.trim();
          if (first.startsWith("var(--ds-text-")) continue;
          expect(pixels(first) ?? 0, `${path}: font-size: ${value}`).toBeGreaterThanOrEqual(13);
          continue;
        }
        for (const size of literals) expect(size, `${path}: font-size: ${value}`).toBeGreaterThanOrEqual(13);
      }
      // The shorthand names its size too: `font: 600 12px var(--ds-font)`.
      for (const match of css.matchAll(/(?<![\w-])font:\s*([^;}]+)/g)) {
        for (const size of match[1]!.matchAll(/(?:^|\s)(\d*\.?\d+(?:px|rem))(?=\s|\/|$)/g)) expect(pixels(size[1]!)!, `${path}: font: ${match[1]}`).toBeGreaterThanOrEqual(13);
      }
    }
    // Small print without its own size never drops under the floor either.
    expect(read("src/components/ui/ui.css")).toMatch(/:where\(small\)\s*\{\s*font-size:\s*max\(var\(--ds-text-xs\), \.8333em\);\s*\}/);
  });
});

describe("readability: faces and weights", () => {
  it("adds a non-condensed face for running text and loads its three weights", () => {
    expect(token("font-text")).toBe('"IBM Plex Sans", "Segoe UI", sans-serif');
    expect(token("font")).toBe('"IBM Plex Sans Condensed", "Segoe UI", sans-serif');
    const main = read("src/main.tsx");
    for (const weight of [400, 500, 600]) expect(main).toContain(`import "@fontsource/ibm-plex-sans/latin-${weight}.css";`);
    expect(main).not.toMatch(/@fontsource\/ibm-plex-sans\/latin-(?:[1-37-9]00)/);
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies["@fontsource/ibm-plex-sans"]).toMatch(/^\^5\./);
    expect(pkg.dependencies["@fontsource/ibm-plex-sans-condensed"]).toMatch(/^\^5\./);
  });

  it("sets explanatory text in the running-text face and keeps UI chrome condensed", () => {
    const ui = read("src/components/ui/ui.css");
    for (const selector of [
      ".ds-page-header p",
      ".ds-section-header .ds-section-header__copy > p",
      ".ds-section-header__more > div",
      ".ds-empty p",
    ]) expect(bodies(ui, selector).join(";"), selector).toMatch(/font-family:\s*var\(--ds-font-text\)/);
    // Headings, buttons, tags, rows and the navigation stay on the condensed face.
    expect(bodies(ui, ".ds-section-header .ds-section-header__copy > :is(h2, h3, h4)").join(";")).toMatch(/var\(--ds-font\)/);
    expect(bodies(ui, ".ds-button").join(";")).toMatch(/var\(--ds-font\)/);
    const rk = read("src/components/ui/regiekamer.css");
    expect(bodies(rk, ".ds-tag").join(";")).toMatch(/var\(--ds-font\)/);
    expect(bodies(rk, ".ds-rows").join(";")).toMatch(/var\(--ds-font\)/);
    // Every screen has explanatory text in the running-text face, not only the primitives.
    const users = componentSheets.filter((path) => /font-family:\s*var\(--ds-font-text\)/.test(read(path)));
    expect(users.length).toBeGreaterThanOrEqual(10);
  });

  it("uses only the loaded weights 400, 500 and 600", () => {
    expect(token("weight-regular")).toBe("500");
    expect(token("weight-strong")).toBe("600");
    // A heavier weight than the loaded files would be synthesised by the browser (smeared strokes).
    for (const path of allSheets) {
      const css = read(path);
      for (const match of css.matchAll(/(?<![\w-])font-weight:\s*([^;}]+)/g)) expect(match[1]!.trim(), path).toMatch(/^(?:400|500|600|inherit|normal|var\(--ds-weight-(?:regular|strong)\))$/);
      for (const match of css.matchAll(/(?<![\w-])font:\s*(\d{3})\s/g)) expect(Number(match[1]), `${path}: font: ${match[1]}`).toBeLessThanOrEqual(600);
    }
  });
});

describe("readability: contrast, leading and measure", () => {
  it("brightens secondary text one step and keeps the hierarchy", () => {
    expect(token("text-muted")).toBe("#c4cad6");
    expect(token("text-subtle")).toBe("#a9b1c1");
  });

  it("has two body line-heights, as tokens", () => {
    expect(token("leading-body")).toBe("1.55");
    expect(token("leading-dense")).toBe("1.35");
    expect(token("leading-tight")).toBe("1.2");
    // Running text and rows use the tokens; a literal line-height is left only for headings and single-line controls.
    for (const path of allSheets) {
      const css = read(path);
      for (const match of css.matchAll(/(?<![\w-])line-height:\s*([^;}]+)/g)) {
        const value = match[1]!.trim();
        if (/^var\(--ds-leading-(?:body|dense|tight)\)$|^(?:inherit|normal)$/.test(value)) continue;
        expect(Number(value), `${path}: line-height: ${value}`).toBeLessThan(1.3);
      }
      for (const match of css.matchAll(/(?<![\w-])font:[^;}]*\/\s*(\d*\.?\d+)\s/g)) expect(Number(match[1]), `${path}: font … / ${match[1]}`).toBeLessThan(1.3);
    }
  });

  it("keeps running text at a readable measure", () => {
    expect(token("measure")).toBe("70ch");
    const ui = read("src/components/ui/ui.css");
    for (const selector of [".ds-section-header .ds-section-header__copy > p", ".ds-section-header__more > div", ".ds-empty p"]) {
      expect(bodies(ui, selector).join(";"), selector).toMatch(/max-width:\s*var\(--ds-measure\)/);
    }
  });
});

describe("readability: numbers", () => {
  it("aligns digits in numeric cells, counters and key figures", () => {
    const rk = read("src/components/ui/regiekamer.css");
    for (const selector of [".ds-rows__cell--end", ".ds-pipeline__value", ".ds-poster__badge", ".ds-steps__label", ".ds-now__meta", ".ds-health"]) {
      expect(bodies(rk, selector).join(";"), selector).toMatch(/font-variant-numeric:\s*tabular-nums/);
    }
    expect(bodies(read("src/components/LedgerWorkspaceRegie.css"), ".gs-tile dd").join(";")).toMatch(/tabular-nums/);
    expect(bodies(read("src/components/shell.css"), ".rk-nav__badge").join(";")).toMatch(/tabular-nums/);
    // The legacy base already aligns digits in strong, dd, td, th and time for every screen.
    expect(read("src/clarity.css")).toMatch(/strong, dd, td, th, time \{ font-variant-numeric: tabular-nums; \}/);
  });
});
