// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

const tokens = readFileSync(resolve(process.cwd(), "src/design/tokens.css"), "utf8");
const token = (name: string): string => {
  const value = tokens.match(new RegExp(`--ds-${name}:\\s*(#[0-9a-fA-F]{6});`))?.[1];
  if (!value) throw new Error(`No hex token --ds-${name}`);
  return value;
};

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

describe("design tokens", () => {
  it("keeps every text and status colour at WCAG AA on every surface", () => {
    for (const surface of ["canvas", "surface", "raised", "overlay"]) {
      for (const foreground of ["text", "text-muted", "text-subtle", "accent", "ok", "warning", "danger", "unknown"]) {
        expect(contrast(token(foreground), token(surface)), `${foreground} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps the text hierarchy: primary brighter than secondary, secondary brighter than tertiary", () => {
    // Readability round (20 Nov 2026) brightened muted and subtle one step; the order of the three must stay.
    expect(luminance(token("text"))).toBeGreaterThan(luminance(token("text-muted")));
    expect(luminance(token("text-muted"))).toBeGreaterThan(luminance(token("text-subtle")));
    expect(contrast(token("text-subtle"), token("overlay"))).toBeGreaterThanOrEqual(6);
  });

  it("separates the accent from the ok tone and folds info into the accent", () => {
    expect(token("accent")).toBe("#7fb0ff");
    expect(token("ok")).toBe("#58c98b");
    expect(tokens).toMatch(/--ds-info:\s*var\(--ds-accent\);/);
    expect(tokens).toMatch(/--ds-info-soft:\s*var\(--ds-accent-soft\);/);
  });

  it("raises contrast on the tokens themselves when the operator asks for high contrast", () => {
    // Slice 9: the preference used to change legacy aliases only, so screens on the tokens ignored it.
    const high = tokens.match(/html\[data-contrast="high"\]\s*\{([^}]*)\}/)?.[1] ?? "";
    const value = (name: string): string => high.match(new RegExp(`--ds-${name}:\\s*(#[0-9a-fA-F]{6});`))?.[1] ?? "";
    for (const surface of ["canvas", "raised", "overlay"]) {
      for (const name of ["text-muted", "text-subtle"]) {
        expect(value(name), name).not.toBe("");
        expect(contrast(value(name), token(surface)), `${name} on ${surface}`).toBeGreaterThan(contrast(token(name), token(surface)));
      }
      for (const name of ["line", "line-soft"]) expect(contrast(value(name), token(surface)), `${name} on ${surface}`).toBeGreaterThan(contrast(token(name), token(surface)));
    }
    const legacy = readFileSync(resolve(process.cwd(), "src/global.css"), "utf8") + readFileSync(resolve(process.cwd(), "src/clarity.css"), "utf8");
    expect(legacy).not.toContain("data-contrast");
  });

  it("uses the flat, angular Regiekamer surfaces", () => {
    expect(token("canvas")).toBe("#12151c");
    expect(token("surface")).toBe(token("canvas"));
    expect(tokens).toMatch(/--ds-radius-sm:\s*4px;/);
    expect(tokens).toMatch(/--ds-radius:\s*6px;/);
    expect(tokens).not.toContain("--ds-shadow-1");
    expect(tokens).toMatch(/--ds-thumb:\s*26px;/);
  });
});
