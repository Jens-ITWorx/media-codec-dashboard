// @ts-expect-error Vitest executes this source-contract helper in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract helper in Node.
import { resolve } from "node:path";

declare const process: { cwd(): string };

export const readSource = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8");
export const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The legacy base: what is left of global.css and clarity.css is the page shell. */
export const globalCss: string = withoutComments(readSource("src/global.css"));
export const baseCss: string = globalCss + withoutComments(readSource("src/clarity.css"));

// Regiekamer slice 9: the nine layers of global.css (index, premium, daily, usability, modernization, composition,
// signature, performance, studio) were resolved into stylesheets next to the components. These hold the rules that
// used to live in the layers, in the order main.tsx loads them.
export const PART_SHEETS = ["GenericPartsRegie", "SharedPartsRegie", "MediaDetailRegie", "ProcessingPartsRegie", "QualityPartsRegie", "OverviewPartsRegie", "StatisticsPartsRegie", "CrossPartsRegie"] as const;
export const part = (name: (typeof PART_SHEETS)[number]): string => withoutComments(readSource(`src/components/${name}.css`));
export const partsCss: string = PART_SHEETS.map((name) => part(name)).join("\n");
