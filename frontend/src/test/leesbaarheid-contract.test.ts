// @ts-expect-error Vitest executes this source-contract test in Node.
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { createRequire } from "node:module";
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

  it("has no 12 px micro size, uppercase or tracking left in any stylesheet", () => {
    // De plank: the micro labels moved to the 13 px floor (.ds-label) and the micro token is gone.
    expect(token("text-micro")).toBe("");
    for (const path of allSheets) {
      const css = read(path);
      expect(css, path).not.toMatch(/var\(--ds-text-micro\)/);
      expect(css, path).not.toMatch(/text-transform:\s*uppercase/);
      expect(css, path).not.toMatch(/letter-spacing:\s*(?![\s0]|normal)/);
    }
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
  it("sets everything in Archivo, one family that ships with the app, with its width axis", () => {
    expect(token("font")).toBe('"Archivo Variable", "Segoe UI", sans-serif');
    expect(token("font-text")).toBe("var(--ds-font)");
    expect(token("font-mono")).toBe("var(--ds-font)");
    // Wide for headings, narrow for the titles on the spines.
    expect(token("stretch-head")).toBe("112%");
    expect(token("stretch-spine")).toBe("70%");
    for (const path of ["src/main.tsx", "acceptance/entry.tsx"]) {
      const fontImports = [...read(path).matchAll(/import "(@fontsource[^"]*)";/g)].map((match) => match[1]!);
      expect(fontImports, path).toEqual(["@fontsource-variable/archivo/wdth.css"]);
    }
    // The file that is really loaded has the axis: without it every stretch would silently be 100%.
    const archivoCss = readFileSync(createRequire(resolve(process.cwd(), "package.json")).resolve("@fontsource-variable/archivo/wdth.css"), "utf8");
    expect(archivoCss).toContain("font-family: 'Archivo Variable';");
    expect(archivoCss).toMatch(/font-stretch:\s*62% 125%/);
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).filter((name) => name.startsWith("@fontsource"))).toEqual(["@fontsource-variable/archivo"]);
  });

  it("sets explanatory text in the running-text face and UI chrome in the UI face", () => {
    const ui = read("src/components/ui/ui.css");
    for (const selector of [
      ".ds-page-header p",
      ".ds-section-header .ds-section-header__copy > p",
      ".ds-section-header__more > div",
      ".ds-empty p",
    ]) expect(bodies(ui, selector).join(";"), selector).toMatch(/font-family:\s*var\(--ds-font-text\)/);
    // Headings, buttons, tags, rows and the navigation use the UI face token.
    expect(bodies(ui, ".ds-section-header .ds-section-header__copy > :is(h2, h3, h4)").join(";")).toMatch(/var\(--ds-font\)/);
    expect(bodies(ui, ".ds-button").join(";")).toMatch(/var\(--ds-font\)/);
    const rk = read("src/components/ui/ui.css");
    expect(bodies(rk, ".ds-tag").join(";")).toMatch(/var\(--ds-font\)/);
    expect(bodies(rk, ".ds-rows").join(";")).toMatch(/var\(--ds-font\)/);
    // Every screen has explanatory text in the running-text face, not only the primitives.
    const users = componentSheets.filter((path) => /font-family:\s*var\(--ds-font-text\)/.test(read(path)));
    expect(users.length).toBeGreaterThanOrEqual(10);
  });

  it("uses the three weights of the design, from the tokens", () => {
    // The light weight was the same 400 as regular; its call sites use regular since task 11.
    expect(token("weight-light")).toBe("");
    expect(token("weight-regular")).toBe("400");
    expect(token("weight-heading")).toBe("620");
    expect(token("weight-strong")).toBe("650");
    for (const path of allSheets) {
      const css = read(path);
      for (const match of css.matchAll(/(?<![\w-])font-weight:\s*([^;}]+)/g)) expect(match[1]!.trim(), path).toMatch(/^(?:400|inherit|normal|var\(--ds-weight-(?:regular|heading|strong)\))$/);
      expect(css, path).not.toMatch(/(?<![\w-])font:\s*\d{3}\s/);
    }
    const heading = bodies(read("src/components/ui/ui.css"), ".ds-page-header h1").join(";");
    expect(heading).toMatch(/font:\s*var\(--ds-weight-heading\)/);
    // The shorthand resets the width, so it has to follow.
    expect(heading).toMatch(/font:[^;]*;\s*font-stretch:\s*var\(--ds-stretch-head\)/);
  });
});

describe("readability: contrast, leading and measure", () => {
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
    const rk = read("src/components/ui/ui.css");
    for (const selector of [".ds-rows__cell--end", ".ds-pipeline__value", ".ds-poster__badge", ".ds-steps__label", ".ds-now__meta", ".ds-health"]) {
      expect(bodies(rk, selector).join(";"), selector).toMatch(/font-variant-numeric:\s*tabular-nums/);
    }
    expect(read("src/components/LedgerWorkspaceRegie.css")).toMatch(/\.gs-insights :is\(\.gs-tile dd, [^{]*\{[^}]*tabular-nums/);
    expect(read("src/components/ui/ui.css")).toMatch(/\.ds-figures :is\(dd, strong\) \{[^}]*tabular-nums/);
    expect(bodies(read("src/components/shell.css"), ".rk-nav__badge").join(";")).toMatch(/tabular-nums/);
    // The legacy base already aligns digits in strong, dd, td, th and time for every screen.
    expect(read("src/clarity.css")).toMatch(/strong, dd, td, th, time \{ font-variant-numeric: tabular-nums; \}/);
  });
});
