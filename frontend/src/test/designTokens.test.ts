// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

const tokens = readFileSync(resolve(process.cwd(), "src/design/tokens.css"), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");

const LIGHT_OFF = 'html[data-light="off"]';
const HIGH = 'html[data-contrast="high"]';
const HIGH_LIGHT_OFF = 'html[data-contrast="high"][data-light="off"]';
const COMPACT = "@media (max-width: 1360px), (max-height: 760px)";
const PHONE = "@media (max-width: 780px)";

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The declarations of the top-level block with exactly this selector; the test fails when the block is missing. */
function block(selector: string): string {
  const body = tokens.match(new RegExp(`(?:^|\\n)${escaped(selector)} \\{([^}]*)\\}`))?.[1];
  if (body === undefined) throw new Error(`No block ${selector}`);
  return body;
}
/** The `:root` declarations inside a media query. */
function mediaRoot(query: string): string {
  const body = tokens.match(new RegExp(`${escaped(query)} \\{\\s*:root \\{([^}]*)\\}`))?.[1];
  if (body === undefined) throw new Error(`No :root in ${query}`);
  return body;
}
const declaration = (body: string, name: string): string => body.match(new RegExp(`--ds-${name}:\\s*([^;]+);`))?.[1]?.trim() ?? "";
/** The value as written in one block; an empty string when the block does not set it. */
const rawToken = (name: string, selector = ":root"): string => declaration(block(selector), name);
/** A hex token as written in one block. */
const token = (name: string, selector = ":root"): string => {
  const value = rawToken(name, selector);
  if (!/^#[0-9a-f]{6}$/.test(value)) throw new Error(`No hex token --ds-${name} in ${selector}`);
  return value;
};

/** The blocks that apply per combination of light and contrast, the weakest first. */
const MODES: Record<string, string[]> = {
  "light on": [":root"],
  "light off": [":root", LIGHT_OFF],
  "high contrast": [":root", HIGH],
  "high contrast, light off": [":root", LIGHT_OFF, HIGH, HIGH_LIGHT_OFF],
};
/** The colour a token shows in a mode: the last block that sets it wins, and aliases are followed. */
function shown(name: string, mode: string): string {
  const value = MODES[mode]!.map((selector) => rawToken(name, selector)).filter(Boolean).at(-1) ?? "";
  const alias = value.match(/^var\(--ds-([\w-]+)\)$/)?.[1];
  return alias ? shown(alias, mode) : value;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

const contrast = (foreground: string, background: string): number => {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
  return (light! + 0.05) / (dark! + 0.05);
};

// Hybride v3 (Architecturaal & Open): warm stone/paper in light, deep obsidian in dark, emerald for active, coral red for stuck.
const PALETTE: Record<string, Record<string, string>> = {
  ":root": { canvas: "#f6f5f1", raised: "#eae8e1", text: "#141614", "text-muted": "#4b4f4a", accent: "#056644", danger: "#b5211a", line: "#d4d1c7", shelf: "#141614", free: "#c9c6bc" },
  [LIGHT_OFF]: { canvas: "#090b0e", raised: "#13171d", text: "#f3f5f7", "text-muted": "#9aa4b2", accent: "#10b981", danger: "#f87171", line: "#232933", shelf: "#1c222b", free: "#2a323e" },
  [HIGH]: { canvas: "#ffffff", raised: "#ffffff", text: "#000000", "text-muted": "#1c1c1c", accent: "#004a2c", danger: "#8a0000", line: "#000000" },
  [HIGH_LIGHT_OFF]: { canvas: "#000000", raised: "#111111", text: "#ffffff", "text-muted": "#eeeeee", accent: "#7ff0b8", danger: "#ffb0a6", line: "#ffffff", shelf: "#ffffff" },
};

describe("design tokens", () => {
  it.each(Object.entries(PALETTE))("has the palette of De plank in %s", (selector, values) => {
    for (const [name, value] of Object.entries(values)) expect(token(name, selector), name).toBe(value);
  });

  it.each(Object.keys(MODES))("keeps every text and status colour at WCAG AA on every surface: %s", (mode) => {
    for (const surface of ["canvas", "surface", "sidebar", "raised", "overlay"]) {
      for (const foreground of ["text", "text-muted", "text-subtle", "accent", "yield", "danger", "ok", "warning", "info", "unknown"]) {
        expect(contrast(shown(foreground, mode), shown(surface, mode)), `${foreground} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(Object.keys(MODES))("keeps the label of a filled control at WCAG AA: %s", (mode) => {
    expect(contrast(shown("on-accent", mode), shown("accent", mode)), "on-accent on accent").toBeGreaterThanOrEqual(4.5);
    expect(contrast(shown("on-action", mode), shown("action", mode)), "on-action on action").toBeGreaterThanOrEqual(4.5);
  });

  it.each(Object.keys(MODES))("keeps the text hierarchy, and a strong line that can bound a control on its own: %s", (mode) => {
    for (const surface of ["canvas", "raised"]) {
      expect(contrast(shown("text", mode), shown(surface, mode))).toBeGreaterThan(contrast(shown("text-muted", mode), shown(surface, mode)));
      expect(contrast(shown("line-strong", mode), shown(surface, mode))).toBeGreaterThanOrEqual(3);
    }
  });

  it("derives the other surfaces, texts and actions from the palette", () => {
    expect(rawToken("surface")).toBe("var(--ds-canvas)");
    expect(rawToken("sidebar")).toBe("var(--ds-canvas)");
    expect(rawToken("overlay")).toBe("var(--ds-raised)");
    expect(rawToken("text-subtle")).toBe("var(--ds-text-muted)");
    expect(rawToken("yield")).toBe("var(--ds-text)");
    expect(rawToken("action")).toBe("var(--ds-text)");
    expect(rawToken("on-action")).toBe("var(--ds-canvas)");
    expect(rawToken("line-strong")).toBe("var(--ds-text-muted)");
    // Text on a soft fill is text on the raised surface, so the AA test above covers it.
    for (const name of ["accent-soft", "yield-soft", "ok-soft", "unknown-soft"]) expect(rawToken(name), name).toBe("var(--ds-raised)");
    expect(rawToken("warning-soft")).toBe("var(--ds-danger-soft)");
    expect(rawToken("danger-soft")).toBe("var(--ds-raised)");
    expect(rawToken("info-soft")).toBe("var(--ds-accent-soft)");
  });

  it("gives status no colours of its own: in order is quiet, a warning is red, words and shape tell them apart", () => {
    expect(rawToken("ok")).toBe("var(--ds-text-subtle)");
    expect(rawToken("unknown")).toBe("var(--ds-text-subtle)");
    expect(rawToken("warning")).toBe("var(--ds-danger)");
    expect(rawToken("info")).toBe("var(--ds-accent)");
  });

  it("lets the native controls follow the light", () => {
    expect(block(":root")).toMatch(/color-scheme:\s*light;/);
    expect(block(LIGHT_OFF)).toMatch(/color-scheme:\s*dark;/);
    for (const selector of [HIGH, HIGH_LIGHT_OFF]) expect(block(selector)).not.toContain("color-scheme");
  });

  it("lets high contrast without light win over both single blocks", () => {
    const position = (selector: string): number => tokens.indexOf(`\n${selector} {`);
    expect(position(LIGHT_OFF)).toBeGreaterThan(-1);
    expect(position(HIGH)).toBeGreaterThan(position(LIGHT_OFF));
    expect(position(HIGH_LIGHT_OFF)).toBeGreaterThan(position(HIGH));
    // Whatever high contrast sets for the light wall is set again without light; nothing of it may leak through.
    const names = [...block(HIGH).matchAll(/--ds-([\w-]+):/g)].map((match) => match[1]!);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(rawToken(name, HIGH_LIGHT_OFF), name).not.toBe("");
  });

  it("has no glow, light line, grain, strip or inspector left in any status or mode", () => {
    // The quiet shell (task 4) stopped reading these; task 11 removed them.
    for (const name of ["ambient-a", "ambient-b", "strip-light", "grain-fade", "strip", "inspector"]) {
      expect(tokens, name).not.toMatch(new RegExp(`--ds-${name}:`));
    }
  });

  it("defines the layout sizes for the wide, the compact and the phone window", () => {
    const sizes = (body: string): string[] => ["bar", "side", "shelf-height"].map((name) => declaration(body, name));
    expect(sizes(block(":root"))).toEqual(["72px", "40px", "220px"]);
    expect(sizes(mediaRoot(COMPACT))).toEqual(["60px", "", "184px"]);
    expect(sizes(mediaRoot(PHONE))).toEqual(["58px", "18px", "172px"]);
    // A phone matches both queries: the later one wins.
    expect(tokens.indexOf(PHONE)).toBeGreaterThan(tokens.indexOf(COMPACT));
    expect(rawToken("thumb")).toBe("26px");
  });

  it("is flat and square, with one ring of 3 px at 3 px", () => {
    expect(rawToken("radius")).toBe("0");
    expect(rawToken("radius-sm")).toBe("2px");
    expect(tokens).not.toContain("--ds-shadow");
    expect(rawToken("focus")).toBe("0 0 0 3px var(--ds-canvas), 0 0 0 6px var(--ds-accent)");
  });

  it("keeps light and contrast in the tokens only", () => {
    const legacy = readFileSync(resolve(process.cwd(), "src/global.css"), "utf8") + readFileSync(resolve(process.cwd(), "src/clarity.css"), "utf8");
    expect(legacy).not.toMatch(/data-contrast|data-light/);
  });
});
