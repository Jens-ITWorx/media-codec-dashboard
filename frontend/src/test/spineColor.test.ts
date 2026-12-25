// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NEUTRAL_SPINE, NEUTRAL_TINTS, neutralSpine, pickSpineColor, quietSpine, readableSpine, shelfSpine } from "../lib/spineColor";

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = channels(hex).map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function sampleGrid(steps: number): string[] {
  const out: string[] = [];
  for (let r = 0; r < steps; r += 1)
    for (let g = 0; g < steps; g += 1)
      for (let b = 0; b < steps; b += 1) {
        const hex = [r, g, b].map((c) => Math.round((c / (steps - 1)) * 255).toString(16).padStart(2, "0")).join("");
        out.push(`#${hex}`);
      }
  return out;
}

function pixelsOf(...runs: [string, number][]): Uint8ClampedArray {
  const total = runs.reduce((sum, [, count]) => sum + count, 0);
  const data = new Uint8ClampedArray(total * 4);
  let offset = 0;
  for (const [hex, count] of runs) {
    const [r, g, b] = channels(hex);
    for (let i = 0; i < count; i += 1) data.set([r, g, b, 255], (offset++) * 4);
  }
  return data;
}

const solid = (hex: string) => pixelsOf([hex, 384]);
const mostlyBlackWithRed = () => pixelsOf(["#000000", 300], ["#a01414", 84]);

describe("readableSpine", () => {
  it("gives every colour a title with at least 4.5:1", () => {
    for (const hex of sampleGrid(15)) {
      const spine = readableSpine(hex);
      expect(contrast(spine.text, spine.background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("leaves a colour that is already readable alone", () => {
    expect(readableSpine("#8f1b22")).toEqual({ background: "#8f1b22", text: "#ffffff" });
  });

  it("uses dark ink on a light colour", () => {
    expect(readableSpine("#e8d9a0").text).toBe("#151715");
  });

  it("darkens a mid tone where neither text colour reaches 4.5:1", () => {
    const mid = "#7a7a7a";
    const spine = readableSpine(mid);
    expect(contrast("#ffffff", mid)).toBeLessThan(4.5);
    expect(spine.background).not.toBe(mid);
    expect(contrast(spine.text, spine.background)).toBeGreaterThanOrEqual(4.5);
  });

  it("has a readable neutral spine", () => {
    expect(contrast(NEUTRAL_SPINE.text, NEUTRAL_SPINE.background)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("pickSpineColor", () => {
  it("takes the colour of a solid poster", () => {
    expect(pickSpineColor(solid("#8f1b22"))!.background).toBe("#8f1b22");
  });

  it("lets black and white count only when nothing else is there", () => {
    expect(pickSpineColor(mostlyBlackWithRed())!.background).toMatch(/^#[89a]/);
    expect(pickSpineColor(solid("#000000"))).not.toBeNull();
    expect(pickSpineColor(pixelsOf(["#ffffff", 50], ["#000000", 10]))!.background).toBe("#ffffff");
  });

  it("prefers the saturated colour over a larger grey area", () => {
    expect(pickSpineColor(pixelsOf(["#808080", 300], ["#1b5fa0", 84]))!.background).toBe("#1b5fa0");
  });

  it("is null without pixels", () => {
    expect(pickSpineColor(new Uint8ClampedArray(0))).toBeNull();
  });

  it("ignores transparent pixels", () => {
    expect(pickSpineColor(new Uint8ClampedArray([200, 10, 10, 0, 200, 10, 10, 0]))).toBeNull();
  });
});

// Audit of De plank: the spine without a poster colour (missing, pending or failed) and the spine of a title that is
// done already. Never one flat brown-grey for the whole shelf, never a near-white spine that vanishes against the wall.
const luminance = (hex: string): number => contrast(hex, "#000000") * 0.05 - 0.05;
const saturation = (hex: string): number => {
  const [r, g, b] = channels(hex);
  const top = Math.max(r, g, b);
  return top === 0 ? 0 : (top - Math.min(r, g, b)) / top;
};
const TITLES = ["Mammals", "Dune", "Heat", "Arrival", "Alien - Earth", "Criminal Minds", "Agatha All Along", "Fight Club", "Toy Story 5", "Cast Away", "Moon", "Andor"];

describe("neutralSpine", () => {
  it("gives the same tint to the same title on every render and poll", () => {
    for (const title of TITLES) expect(neutralSpine(title)).toEqual(neutralSpine(title));
  });

  it("varies over a shelf of titles: at least five muted tints, each readable and darker than the light wall", () => {
    const tints = new Set(TITLES.map((title) => neutralSpine(title).background));
    expect(tints.size).toBeGreaterThanOrEqual(5);
    for (const title of TITLES) {
      const spine = neutralSpine(title);
      expect(contrast(spine.text, spine.background), title).toBeGreaterThanOrEqual(4.5);
      expect(saturation(spine.background), title).toBeLessThan(0.45);
      expect(luminance(spine.background), title).toBeLessThan(luminance("#c6c8c5"));
    }
  });

  it("keeps the old neutral for a spine without a title", () => {
    expect(neutralSpine("")).toEqual(NEUTRAL_SPINE);
  });
});

describe("shelfSpine", () => {
  it("never gives a near-white spine, and keeps the title readable", () => {
    for (const hex of ["#ffffff", "#f4f1e8", "#e8c88a", "#dfe6f0"]) {
      const spine = shelfSpine(hex);
      expect(luminance(spine.background), hex).toBeLessThanOrEqual(0.42);
      expect(contrast(spine.text, spine.background), hex).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("leaves a darker poster colour as it is", () => {
    expect(shelfSpine("#8f1b22")).toEqual(readableSpine("#8f1b22"));
  });
});

describe("quietSpine", () => {
  it("lets a title that is done step back: its own colour with little saturation, still readable, never near-white", () => {
    for (const hex of ["#8f1b22", "#04a6e7", "#e8c88a", "#1b5fa0", "#675f53"]) {
      const quiet = quietSpine(shelfSpine(hex));
      expect(saturation(quiet.background), hex).toBeLessThan(Math.max(0.2, saturation(hex) * 0.5));
      expect(contrast(quiet.text, quiet.background), hex).toBeGreaterThanOrEqual(4.5);
      expect(luminance(quiet.background), hex).toBeLessThanOrEqual(0.42);
    }
    // Two different posters stay two different spines.
    expect(quietSpine(shelfSpine("#8f1b22")).background).not.toBe(quietSpine(shelfSpine("#04a6e7")).background);
  });
});

declare const process: { cwd(): string };

describe("the done cap of a spine that is AV1 already (--ds-done)", () => {
  const tokens = readFileSync(resolve(process.cwd(), "src/design/tokens.css"), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const doneIn = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const body = tokens.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`))?.[1] ?? "";
    return body.match(/--ds-done:\s*(#[0-9a-f]{6});/)?.[1] ?? "";
  };
  const themes = {
    light: doneIn(":root"),
    dark: doneIn('html[data-light="off"]'),
    high: doneIn('html[data-contrast="high"]'),
    "high dark": doneIn('html[data-contrast="high"][data-light="off"]'),
  };
  /** Every quiet spine there can be: the six neutral tints and a dense grid of poster colours, through quietSpine. */
  const quiet = [...NEUTRAL_TINTS.map((tint) => quietSpine(readableSpine(tint))), ...sampleGrid(9).map((hex) => quietSpine(shelfSpine(hex)))];

  it("is set in the light, dark and both high-contrast themes, as a neutral tone and not the green of what runs now", () => {
    for (const [theme, hex] of Object.entries(themes)) {
      expect(hex, theme).toMatch(/^#[0-9a-f]{6}$/);
      const [r, g, b] = channels(hex);
      expect(Math.max(r, g, b) - Math.min(r, g, b), theme).toBeLessThanOrEqual(6);
    }
  });

  it("keeps every quiet spine dark enough for white text, so one light cap stands out on all of them", () => {
    for (const spine of quiet) {
      expect(spine.text).toBe("#ffffff");
      expect(contrast("#ffffff", spine.background), spine.background).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("reaches at least 3:1 against every quiet spine, and against the lightest one allowed, in every theme", () => {
    // The lightest background on which white text still reaches 4.5:1 bounds every quiet spine.
    const bound = (1.05 / 4.5 - 0.05);
    for (const [theme, hex] of Object.entries(themes)) {
      for (const spine of quiet) expect(contrast(hex, spine.background), `${theme} on ${spine.background}`).toBeGreaterThanOrEqual(3);
      const [r, g, b] = channels(hex).map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      const cap = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      expect((cap + 0.05) / (bound + 0.05), theme).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("the cabinet of the wall and its todo stripes (tokens.css)", () => {
  const tokens = readFileSync(resolve(process.cwd(), "src/design/tokens.css"), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const valueIn = (selector: string, name: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const body = tokens.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`))?.[1] ?? "";
    return body.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`))?.[1] ?? "";
  };
  const selectors = {
    light: ":root",
    dark: 'html[data-light="off"]',
    high: 'html[data-contrast="high"]',
    "high dark": 'html[data-contrast="high"][data-light="off"]',
  };
  /** The theme blocks stack: a later block overrides an earlier one, so read each theme through its cascade. */
  const cascade: Record<string, string[]> = {
    light: [selectors.light],
    dark: [selectors.light, selectors.dark],
    high: [selectors.light, selectors.high],
    "high dark": [selectors.light, selectors.dark, selectors.high, selectors["high dark"]],
  };
  const resolved = (theme: string, name: string): string => {
    let found = "";
    for (const selector of cascade[theme]!) found = valueIn(selector, name) || found;
    return found;
  };

  it("cabinet ink reaches 4.5:1 on the niche in every theme", () => {
    for (const theme of Object.keys(cascade)) {
      const ink = resolved(theme, "--ds-cabinet-ink");
      const niche = resolved(theme, "--ds-cabinet-niche");
      expect(ink, theme).toMatch(/^#[0-9a-f]{6}$/);
      expect(niche, theme).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrast(ink, niche), theme).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("cabinet ink reaches 4.5:1 on the lacquer and on the deep end of the niche in every theme", () => {
    for (const theme of Object.keys(cascade)) {
      const ink = resolved(theme, "--ds-cabinet-ink");
      expect(contrast(ink, resolved(theme, "--ds-cabinet")), `${theme} lacquer`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, resolved(theme, "--ds-cabinet-niche-deep")), `${theme} niche-deep`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("looks the same in light and dark: niche and board do not change with the theme", () => {
    for (const name of ["--ds-cabinet", "--ds-cabinet-deep", "--ds-cabinet-niche", "--ds-cabinet-niche-deep", "--ds-cabinet-board", "--ds-cabinet-board-deep"]) {
      expect(resolved("dark", name), name).toBe(resolved("light", name));
    }
  });

  it("todo stripes reach 3:1 on the niche in every theme", () => {
    for (const theme of Object.keys(cascade)) {
      const niche = resolved(theme, "--ds-cabinet-niche");
      for (const name of ["--ds-todo-hevc", "--ds-todo-h264"]) {
        const stripe = resolved(theme, name);
        expect(stripe, `${theme} ${name}`).toMatch(/^#[0-9a-f]{6}$/);
        expect(contrast(stripe, niche), `${theme} ${name}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("defines every cabinet token in the light and dark theme and the two high-contrast blocks", () => {
    for (const name of ["--ds-cabinet", "--ds-cabinet-deep", "--ds-cabinet-niche", "--ds-cabinet-niche-deep", "--ds-cabinet-board", "--ds-cabinet-board-deep", "--ds-cabinet-ink", "--ds-todo-hevc", "--ds-todo-h264"]) {
      for (const theme of Object.keys(cascade)) expect(resolved(theme, name), `${theme} ${name}`).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(resolved("high", "--ds-cabinet-niche")).toBe("#000000");
    expect(resolved("high dark", "--ds-cabinet-board")).toBe("#ffffff");
    expect(resolved("high", "--ds-todo-hevc")).toBe("#f3e6c4");
    expect(resolved("high", "--ds-todo-h264")).toBe("#ff7a66");
  });
});
