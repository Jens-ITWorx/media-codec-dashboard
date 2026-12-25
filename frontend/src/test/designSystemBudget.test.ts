// @ts-expect-error Vitest executes this source-contract test in Node.
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8");
const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;
const lines = (text: string): number => text.split("\n").length;
/** True when the selector names exactly this class, not a longer class that starts with it. */
const hasClass = (selector: string, className: string): boolean => new RegExp(`${className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(selector);

const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
/** Every stylesheet that lives next to a component. Since slice 9 all of them are written on the design system. */
const componentSheets: string[] = readdirSync(resolve(process.cwd(), "src/components"), { recursive: true }).map(String).filter((name: string) => name.endsWith(".css")).map((name: string) => `src/components/${name.split("\\").join("/")}`).sort();
/** New view De wand, budgeted separately from the 420,299-byte ratchet against Nachtvenster leftovers. */
const WALL_SHEETS = ["src/components/LibraryWall.css", "src/components/ShelfZoom.css"];
/** The stylesheets that took over the rules of the former legacy layers, in the order main.tsx loads them. */
const PART_SHEETS = ["GenericPartsRegie", "SharedPartsRegie", "MediaDetailRegie", "ProcessingPartsRegie", "QualityPartsRegie", "OverviewPartsRegie", "StatisticsPartsRegie", "CrossPartsRegie"].map((name) => `src/components/${name}.css`);
/** The selectors of every rule in a stylesheet text (comments removed first). */
const selectorsOf = (css: string): string[] => [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);

// Ratchet from the audit of 29 Oct 2026: legacy styling may only shrink. Lower
// these numbers in the PR that removes the rules; never raise them.
// Slice 9 reached the target of the Regiekamer spec (global.css under 2,500 lines, fewer than 50 !important).
// Afwerking slice 1 removed the two dead page widths (overridden by `max-width: none !important`): the frame is --ds-page-max.
const LEGACY_BUDGET = { globalLines: 243, important: 25, hexColours: 0 };

const SYSTEM_BREAKPOINTS = new Set(["(max-width: 780px)", "(max-width: 1180px)", "(min-width: 1181px)"]);
/** The compact bar and shelf from 1360 px wide or 760 px high down, so 1280×720 is compact.
    The only window query besides the three widths; it may size the bar and the shelf, nothing else. */
const COMPACT_QUERY = "(max-width: 1360px), (max-height: 760px)";

/** A selector list split at its top-level commas. */
function selectorParts(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of selector) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (char === "," && depth === 0) { out.push(current.trim()); current = ""; } else current += char;
  }
  out.push(current.trim());
  return out;
}
/** The last compound of a selector: the element the rule styles. `:is()`, `:not()` and `:has()` count as part of it. */
function subjectOf(selector: string): string {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index]!;
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (depth === 0 && /[\s>+~]/.test(char)) start = index + 1;
  }
  // Only what the element itself is: what sits inside :has() is something it contains.
  return selector.slice(start).replace(/:has\((?:[^()]|\([^()]*\))*\)/g, "");
}
/** Every source file of the app, for the markup checks. */
const sourceFiles: string[] = readdirSync(resolve(process.cwd(), "src"), { recursive: true }).map(String).filter((name: string) => name.endsWith(".tsx") && !/^test[\\/]/.test(name)).map((name: string) => `src/${name.split("\\").join("/")}`);
/** The static class names of an attribute value: a plain string, or every string literal inside `{...}`. */
function classNames(value: string): string[] {
  const literals = value.startsWith('"') ? [value.slice(1, -1)] : [...value.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)].map((match) => (match[1] ?? match[2] ?? match[3]!).replace(/\$\{[^}]*\}/g, " "));
  return literals.flatMap((text) => text.split(/\s+/)).filter((name) => /^[a-z][\w-]*$/.test(name));
}
/** The classes the markup puts on a control: a form element, a tab or a tab list. Read from the source, so no list has to be kept. */
const CONTROL_CLASSES: Set<string> = new Set(sourceFiles.flatMap((path) => {
  const source = read(path);
  const found: string[] = [];
  for (const match of source.matchAll(/className=("[^"]*"|\{)/g)) {
    let value = match[1]!;
    if (value === "{") {
      // The attribute value up to its matching brace.
      let depth = 0;
      let end = match.index! + "className=".length;
      for (; end < source.length; end += 1) { if (source[end] === "{") depth += 1; if (source[end] === "}") { depth -= 1; if (depth === 0) break; } }
      value = source.slice(match.index! + "className=".length, end + 1);
    }
    // The element that carries the attribute: the last tag opened before it, and its attributes until the next tag.
    const tagStart = source.lastIndexOf("<", match.index!);
    const tag = source.slice(tagStart).match(/^<([\w.]+)/)?.[1] ?? "";
    const nextTag = source.indexOf("<", match.index! + match[0].length);
    const attributes = source.slice(tagStart, nextTag === -1 ? undefined : nextTag);
    if (/^(?:button|input|select|textarea)$/.test(tag) || /role="tab(?:list)?"/.test(attributes)) found.push(...classNames(value));
  }
  return found;
}));

describe("design system budget", () => {
  const legacy = read("src/global.css") + read("src/clarity.css");
  // Slice 9 moved the rules of the legacy layers to the stylesheets next to the components: a class that must be
  // gone is looked for everywhere, and a class that must keep its rules may have them in any stylesheet.
  const everywhere = [legacy, ...componentSheets.map((path) => read(path))].join("\n");

  it("does not grow the legacy stylesheets", () => {
    expect(lines(read("src/global.css"))).toBeLessThanOrEqual(LEGACY_BUDGET.globalLines);
    expect(count(legacy, /!important/g)).toBeLessThanOrEqual(LEGACY_BUDGET.important);
    expect(new Set(legacy.match(/#[0-9a-fA-F]{3,8}\b/g)).size).toBeLessThanOrEqual(LEGACY_BUDGET.hexColours);
  });

  it("meets the target of the Regiekamer spec for the legacy layers", () => {
    // Spec section 11, slice 9: global.css under 2,500 lines and fewer than 50 !important.
    expect(lines(read("src/global.css"))).toBeLessThan(2_500);
    expect(count(legacy, /!important/g)).toBeLessThan(50);
    // What is left is the page shell: no rule in the legacy layers styles a component class any more.
    const shell = /^(?:app-shell|dashboard(?:--[\w-]+)?|sr-only|processing-live|statistics-workspace|processing-records__panel)$/;
    const classes = new Set(selectorsOf(withoutComments(legacy)).flatMap((selector) => [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1]!)));
    expect([...classes].filter((name) => !shell.test(name))).toEqual([]);
  });

  it("keeps the system stylesheets on tokens and the three breakpoints", () => {
    const tokens = withoutComments(read("src/design/tokens.css"));
    // Slice 9: every stylesheet next to a component is on the design system; there is no list to add to any more.
    for (const known of ["src/components/ui/ui.css", "src/components/shell.css", "src/components/AuthGate.css", "src/components/IntegrationCards.css", "src/components/SourceProblemsPanel.css", ...PART_SHEETS]) expect(componentSheets).toContain(known);
    for (const path of componentSheets) {
      const css = withoutComments(read(path));
      expect(css, path).not.toContain("!important");
      // Colours are defined once, in the tokens; components only reference them.
      expect(css, path).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
      const widths = [...css.replaceAll(`@media ${COMPACT_QUERY}`, "@media compact").matchAll(/@media\s*(\([^)]*width[^)]*\))/g)].map((match) => match[1]!.replace(/\s+/g, " "));
      for (const width of widths) expect(SYSTEM_BREAKPOINTS, path).toContain(width);
      // No media query on the height of the window either: only the three widths, the motion preference and a
      // coarse pointer. `(pointer: coarse)` is allowed only to leave out hints that make no sense on a touch screen
      // (such as "Navigeer met de pijltjestoetsen"); it is never a layout breakpoint and never changes sizes or order.
      for (const query of css.matchAll(/@media\s*([^{]+)\{/g)) {
        if (query[1]!.trim() === COMPACT_QUERY) continue;
        expect(query[1]!.trim(), path).toMatch(/^\((?:max-width: 780px|max-width: 1180px|min-width: 1181px|prefers-reduced-motion: (?:reduce|no-preference)|pointer: coarse)\)$/);
      }
    }
    expect(tokens).not.toContain("!important");
  });

  it("reveals details on hover or focus without moving anything (Rust, spec 8b)", () => {
    const css = withoutComments(read("src/components/ui/ui.css"));
    const rule = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
      return css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    };
    const hidden = rule(".ds-reveal-row, .ds-reveal-sec");
    expect(hidden).toMatch(/opacity:\s*0;/);
    expect(hidden).toMatch(/transition:\s*opacity var\(--ds-duration\)/);
    const shown = rule('.ds-reveal-host:is(:hover, :focus-within) .ds-reveal-row, [aria-selected="true"] .ds-reveal-row, .ds-section:is(:hover, :focus-within) .ds-reveal-sec');
    expect(shown).toMatch(/opacity:\s*1;/);
    // Space stays reserved: no rule for the reveal classes toggles display or visibility, also not in high contrast.
    for (const match of css.matchAll(/([^{}]*ds-reveal[^{}]*)\{([^}]*)\}/g)) expect(match[2]!, match[1]!).not.toMatch(/display|visibility/);
    expect(css).not.toMatch(/data-contrast[^{]*ds-reveal/);
    // Motion off: no fade.
    expect(css).toMatch(/html\[data-motion="reduced"\] :is\(\.ds-reveal-row, \.ds-reveal-sec\)\s*\{\s*transition:\s*none;/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*html:not\(\[data-motion="full"\]\) :is\(\.ds-reveal-row, \.ds-reveal-sec\)\s*\{\s*transition:\s*none;/);
    // Only tokens: no raw colour in the primitive.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });

  it("makes 1280×720 compact with one query, used only for the bar and the blocker line", () => {
    // Nachtvenster ruling: the tokens and the shell share the query; no stylesheet uses another height query.
    // De plank: the strip is gone; in the shell the query may only size the bar and the blocker line.
    const tokens = withoutComments(read("src/design/tokens.css"));
    expect(tokens).toContain(`@media ${COMPACT_QUERY} {`);
    const shell = withoutComments(read("src/components/shell.css"));
    for (const block of shell.split(`@media ${COMPACT_QUERY} {`).slice(1).map((rest) => rest.split(/\n\}/)[0]!)) {
      for (const selector of selectorsOf(block)) expect(selector.trim()).toMatch(/^\.(?:rk-top|rk-nav|rk-live|rk-toggles|rk-blocker|rk-body)/);
    }
    for (const path of componentSheets) {
      const css = withoutComments(read(path));
      for (const query of css.matchAll(/@media\s*([^{]+)\{/g)) if (/height/.test(query[1]!)) expect(query[1]!.trim(), path).toBe(COMPACT_QUERY);
    }
  });

  it("has no legacy alias left: the two layout variables are the only custom properties outside the tokens", () => {
    // Until slice 9 the old `--mf-*` names pointed at the tokens. Nothing reads them any more.
    const everything = [...componentSheets, "src/global.css", "src/clarity.css"].map((path) => withoutComments(read(path))).join("\n");
    expect([...new Set([...everything.matchAll(/var\((--mf-[\w-]+)/g)].map((match) => match[1]!))].sort()).toEqual(["--mf-sidebar-width", "--mf-topbar-height"]);
    expect([...new Set([...withoutComments(legacy).matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]!))].sort()).toEqual(["--mf-sidebar-width", "--mf-topbar-height"]);
  });

  it("loads the part stylesheets after the legacy base, in a fixed order", () => {
    // They hold the resolved rules of the former layers and keep that place in the cascade: after global.css and
    // clarity.css, before the stylesheets of the lazily loaded screens.
    const main = read("src/main.tsx");
    const order = ["./design/tokens.css", "./global.css", "./clarity.css", ...PART_SHEETS.map((path) => path.replace("src/", "./"))].map((path) => main.indexOf(`import "${path}";`));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
  });

  it("moves nothing in the parts except live indicators, progress and skeletons", () => {
    // Spec section 10. The login illustration with its own animation is gone (De plank): the sign-in shelf stands still.
    const allowed = /^(?:none|(?:mf-pulse|mf-worker-progress|processing-queue-stream|quality-dossier-sweep|mf-skeleton-pulse)\b.*)$/;
    for (const path of [...PART_SHEETS, ...componentSheets.filter((sheet) => /(?:AuthGate|IntegrationCards|LedgerPeriodFilter|LibraryWorkspace|MediaEvidenceHeader|MediaTimeline|ProcessingActiveTasks|ProcessingCandidatePreview|ProcessingWorkspace|QualityAuditWorkspace|RecentImportPipeline|SourceProblemsPanel)\.css$/.test(sheet))]) {
      const css = withoutComments(read(path));
      expect(css, path).not.toMatch(/(?<![\w-])transition(?:-[\w-]+)?\s*:\s*(?!none)/);
      for (const match of css.matchAll(/(?<![\w-])animation\s*:\s*([^;}]+)/g)) expect(match[1]!.trim(), path).toMatch(allowed);
      expect(css, path).not.toMatch(/text-transform:\s*uppercase|letter-spacing:\s*(?![\s0]|normal)|text-shadow|backdrop-filter/);
    }
  });

  it("moves the shelf only by transform, width, opacity and light, and only when motion is allowed", () => {
    // De plank: a spine lifts (transform) and a converted spine shrinks once (width). Hybride v3 (mockup pass 2): the
    // dense cabinet lets its cases rise in on arrival, lights a case under the pointer (filter) and lets the light of
    // the running case pulse (opacity). No colour fades.
    const css = withoutComments(read("src/components/ui/shelf.css"));
    for (const match of css.matchAll(/(?<![\w-])transition(?:-property)?\s*:\s*([^;}]+)/g)) expect(match[1]!.replace(/\([^()]*\)/g, "()").trim()).toMatch(/^(?:none|(?:transform|filter)\b[^,]*)$/);
    for (const match of css.matchAll(/(?<![\w-])animation(?:-name)?\s*:\s*([^;}]+)/g)) expect(match[1]!.trim()).toMatch(/^(?:none|(?:ds-spine-shrink|ds-spine-in|ds-spine-glow)\b.*)$/);
    for (const frames of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) {
      expect(["ds-spine-shrink", "ds-spine-in", "ds-spine-glow"]).toContain(frames[1]);
      for (const declaration of frames[2]!.matchAll(/([\w-]+)\s*:/g)) expect(["transform", "width", "opacity"]).toContain(declaration[1]);
    }
    // Every moving rule waits for the shelf to say that motion is allowed (useMotionAllowed).
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/(?<![\w-])(?:transition|animation)\s*:\s*(?!none)/.test(rule[2]!)) expect(rule[1]!.trim()).toMatch(/^\.ds-shelf--moving[ .]/);
    }
  });

  it("lets the lying spine of Verwerking glide only in width, 1s linear, and only when motion is allowed", () => {
    // De plank: the running conversion lies on its side; its done part and the line follow the progress. Nothing else moves.
    const css = withoutComments(read("src/components/LyingSpine.css"));
    // Hybride v3 (mockup pass 2): the cover's glow breathes and the running step pulses, only while motion is allowed,
    // and only in opacity and scale.
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/(?<![\w-])animation(?:-[\w-]+)?\s*:\s*(?!none)/.test(rule[2]!)) expect(rule[1]!.trim()).toMatch(/^\.pw-lying--moving /);
    }
    for (const frames of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)) {
      for (const declaration of frames[2]!.matchAll(/([\w-]+)\s*:/g)) expect(["transform", "opacity"]).toContain(declaration[1]);
    }
    const moving = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((rule) => /(?<![\w-])transition(?:-[\w-]+)?\s*:/.test(rule[2]!));
    expect(moving.length).toBeGreaterThan(0);
    for (const rule of moving) {
      expect(rule[1]!.trim()).toMatch(/^\.pw-lying--moving /);
      for (const match of rule[2]!.matchAll(/(?<![\w-])transition(?:-[\w-]+)?\s*:\s*([^;}]+)/g)) {
        for (const part of match[1]!.split(",")) expect(part.trim()).toMatch(/^(?:width|left) 1s linear$/);
      }
    }
  });

  it("has no capitals for labels and no numbered headings", () => {
    // De plank: one family, no capitals for labels, no "01 /" before a heading. Nachtvenster's exception is gone.
    for (const path of ["src/global.css", "src/clarity.css", ...componentSheets]) {
      const css = withoutComments(read(path));
      expect(css, path).not.toMatch(/text-transform:\s*uppercase/);
      expect(css, path).not.toMatch(/letter-spacing:\s*(?![\s0]|normal)/);
    }
    const components = sourceFiles.filter((path) => path.startsWith("src/components/"));
    expect(components.length).toBeGreaterThan(0);
    for (const path of components) expect(read(path), path).not.toMatch(/(?<![\w.])\d{2} \//);
    expect(read("src/components/ui/index.tsx")).not.toContain("ds-section-header__index");
  });

  it("marks the current page in ink and keeps the phone navigation at the bottom", () => {
    const css = withoutComments(read("src/components/shell.css"));
    expect(css).toMatch(/\.rk-nav__link\[aria-current="page"\]\s*\{[^}]*font-weight:\s*var\(--ds-weight-strong\);[^}]*border-bottom:\s*2px solid var\(--ds-accent\)/);
    const phone = css.split("@media (max-width: 780px) {").slice(1).join("\n");
    expect(phone).toMatch(/\.rk-nav\s*\{[^}]*position:\s*fixed;[^}]*height:\s*58px/);
    // Licht and Beweging move to Instellingen below 1181 px (a phone included): the bar has no room for them there.
    const narrow = css.split("@media (max-width: 1180px) {").slice(1).map((rest) => rest.split(/\r?\n\}/)[0]!).join("\n");
    expect(narrow).toMatch(/\.rk-toggles\s*\{\s*display:\s*none;\s*\}/);
    // A blocker never folds away: on a phone its title and age take a full row each, and the page offset follows the
    // measured height of the line.
    expect(phone).toMatch(/\.rk-blocker > :is\(\.rk-blocker__title, \.rk-blocker__stale\)\s*\{\s*flex:\s*1 1 100%;/);
    expect(css).toMatch(/\.app-shell:has\(> \.rk-blocker\)\s*\{\s*--mf-topbar-height:\s*calc\(var\(--ds-bar\) \+ var\(--rk-blocker-height, var\(--ds-tap-target\)\)\);/);
    expect(css).not.toMatch(/\.rk-blocker\s*\{[^}]*(?<![\w-])height:/);
    // At every width the title and the age wrap instead of ending in an ellipsis.
    expect(css).toMatch(/\.rk-blocker > :is\(\.rk-blocker__title, \.rk-blocker__stale\)\s*\{[^}]*white-space:\s*normal/);
  });

  it("draws one system focus ring that no state can take away", () => {
    // The legacy ring was forced with !important. The system ring has the lowest weight, so a component may replace it
    // with its own ring, but nothing may simply remove it.
    const ui = withoutComments(read("src/components/ui/ui.css"));
    expect(ui).toMatch(/:where\(a, button, input, select, textarea, summary, \[role="button"\], \[role="tab"\], \[tabindex\]:not\(\[tabindex="-1"\]\)\):focus-visible\s*\{\s*outline:\s*3px solid var\(--ds-accent\);\s*outline-offset:\s*3px;\s*\}/);
    expect(withoutComments(legacy)).not.toContain("focus-visible");
    for (const path of componentSheets) {
      const css = withoutComments(read(path));
      const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match, index) => ({ body: match[2]!, index, selector: match[1]!.replace(/\s+/g, " ").trim() }));
      for (const rule of rules) {
        if (!/outline(?:-style)?:\s*(?:none|0)\b/.test(rule.body)) continue;
        // Taking the outline away is only allowed in a focus rule that draws another ring.
        expect(rule.selector, path).toMatch(/:focus/);
        expect(rule.body, `${path} ${rule.selector}`).toMatch(/box-shadow:\s*(?:var\(--ds-focus\)|inset 0 0 0 3px var\(--ds-accent\))/);
      }
      // A chosen or pressed state that draws a box-shadow (an underline, an edge) must not be the last word for a
      // focused control: a later focus rule, for the chosen control itself or for the control in general, follows it.
      const chosen = /\[aria-(?:pressed|selected|current|checked)(?:="[^"]*")?\]|--(?:active|selected|current)(?![\w-])/;
      const parts = (selector: string): string[] => { const out: string[] = []; let depth = 0; let current = ""; for (const char of selector) { if (char === "(") depth += 1; if (char === ")") depth -= 1; if (char === "," && depth === 0) { out.push(current.trim()); current = ""; } else current += char; } out.push(current.trim()); return out; };
      for (const rule of rules.filter((candidate) => !/:focus/.test(candidate.selector) && /box-shadow:\s*(?!none)/.test(candidate.body))) {
        // Only where the chosen state is on the element that gets the shadow, not on an ancestor of it.
        const subject = (selector: string): string => { let depth = 0; let start = 0; for (let i = 0; i < selector.length; i += 1) { const char = selector[i]!; if (char === "(") depth += 1; if (char === ")") depth -= 1; if (depth === 0 && (char === " " || char === ">")) start = i + 1; } return selector.slice(start); };
        for (const part of parts(rule.selector).filter((candidate) => chosen.test(subject(candidate)))) {
          const general = part.replace(/(?:\[aria-(?:pressed|selected|current|checked)(?:="[^"]*")?\])+$/, "");
          const followed = rules.some((later) => later.index > rule.index && /box-shadow:|outline:\s*\d/.test(later.body) && parts(later.selector).some((candidate) => candidate === `${part}:focus-visible` || (general !== part && candidate === `${general}:focus-visible`)));
          expect(followed, `${path}: ${part} has no focus rule after it`).toBe(true);
        }
      }
    }
  });

  it("finds the classes of controls in the markup", () => {
    // The guard below depends on this list; a few known controls prove that it is read from the markup.
    for (const name of ["ds-button", "detail-tabs", "detail-tab", "ollama-reports__analyze", "login-submit", "ins-choice"]) expect(CONTROL_CLASSES, name).toContain(name);
    expect(CONTROL_CLASSES).not.toContain("ollama-reports__workspace");
  });

  it("bounds no control with the ordinary hairline alone, and draws every ring 3 px wide", () => {
    // De plank: the ordinary line reaches only 1.56:1 on the wall. A control is framed by --ds-line-strong. A control
    // is a form element or a tab, or any element that carries a class the markup puts on one (CONTROL_CLASSES).
    const isControl = (subject: string): boolean => /^(?:button|input|select|textarea)(?![\w-])/.test(subject)
      || /\[role="?tab(?:list)?"?\]/.test(subject)
      || [...subject.matchAll(/\.([\w-]+)/g)].some((match) => CONTROL_CLASSES.has(match[1]!));
    const plainLine = /(?<![\w-])border(?:-color)?:(?:[^;]*solid)?\s*var\(--ds-line(?:-soft)?\)/;
    const framedByLine: string[] = [];
    for (const path of componentSheets) {
      const css = withoutComments(read(path));
      for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = match[1]!.replace(/\s+/g, " ").trim();
        // Only a rule for the control itself (the last compound of the selector), not for something that holds one.
        if (selectorParts(selector).some((part) => isControl(subjectOf(part))) && plainLine.test(match[2]!)) framedByLine.push(`${path}: ${selector}`);
        if (/:focus/.test(selector) && !/:hover/.test(selector)) expect(match[2]!, `${path}: ${selector}`).not.toMatch(/outline:\s*[12]px|inset 0 0 0 [12]px/);
      }
    }
    expect(framedByLine).toEqual([]);
  });

  it("switches the light without a transition: no colour fades", () => {
    // A fading background under text that already changed is unreadable for a moment (design, "Beweging").
    for (const path of componentSheets) {
      for (const match of withoutComments(read(path)).matchAll(/(?<![\w-])transition(?:-property)?:\s*([^;}]+)/g)) expect(match[1]!, path).not.toMatch(/color|background|\ball\b|--ds-(?:ambient|strip)/);
      expect(withoutComments(read(path)), path).not.toContain("color-scheme");
    }
  });

  it("fills a primary button with the action colours, and with the accent when pointed at", () => {
    const rule = (path: string, selector: string): string => [...withoutComments(read(path)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((match) => match[1]!.replace(/\s+/g, " ").trim() === selector).map((match) => match[2]!).join(";");
    for (const [path, selector] of [
      ["src/components/AuthGate.css", ".auth-gate .login-submit"],
      ["src/components/ProcessingPartsRegie.css", ".tdarr-stage__action .tdarr-primary"],
      ["src/components/ProcessingPartsRegie.css", ".processing-recovery-review .processing-recovery-primary"],
    ] as const) {
      expect(rule(path, selector), selector).toMatch(/background:\s*var\(--ds-action\);[^}]*(?<![\w-])color:\s*var\(--ds-on-action\)/);
      expect(rule(path, `${selector}:hover:not(:disabled)`), selector).toMatch(/background:\s*var\(--ds-accent\);[^}]*(?<![\w-])color:\s*var\(--ds-on-accent\)/);
    }
  });

  it("puts only the matching text colour on a filled surface", () => {
    for (const path of componentSheets) {
      for (const match of withoutComments(read(path)).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const fill = match[2]!.match(/(?<![\w-])background(?:-color)?:\s*var\(--ds-(accent|action|danger|warning|ok|text)\)/)?.[1];
        const colour = match[2]!.match(/(?<![\w-])color:\s*([^;}]+)/)?.[1]?.trim();
        // A button that only gets a fill keeps the ink of the ordinary button on it.
        if (fill && /(?:^|[\s>+~])button(?![\w-])/.test(match[1]!)) expect(colour, `${path}: ${match[1]!.trim()}`).toBeDefined();
        // Text sits only on the two fills that have a text colour of their own; the others are marks, bars and dots.
        if (fill && colour) expect(["accent", "action"], `${path}: ${match[1]!.trim()} has text on --ds-${fill}`).toContain(fill);
        if (fill && colour) expect(colour, `${path}: ${match[1]!.trim()}`).toBe(`var(--ds-on-${fill})`);
      }
    }
  });

  it("names no typeface outside the tokens and has no Card primitive left", () => {
    // De plank (14 Dec 2026): Archivo is the one family; leesbaarheid-contract.test.ts asserts what is loaded.
    // No stylesheet names a typeface itself: every family comes from the three font tokens.
    const sheets = ["src/global.css", "src/clarity.css", ...componentSheets];
    for (const path of sheets) {
      const css = withoutComments(read(path));
      expect(css, path).not.toMatch(/Archivo|IBM Plex|JetBrains|Space Grotesk|Manrope|Aptos|Iowan|Palatino|Georgia|Segoe|ui-monospace/);
      for (const match of css.matchAll(/font-family:\s*([^;}]+)/g)) expect(match[1]!.trim(), path).toMatch(/^(?:var\(--(?:ds-font|ds-font-text|ds-font-mono)\)|inherit)(?: !important)?$/);
    }
    expect(read("src/components/ui/index.tsx")).not.toMatch(/export function Card\b/);
    expect(read("src/components/ui/ui.css")).not.toContain(".ds-card");
  });

  it("has no legacy shell styles left and defines the two layout variables once", () => {
    // The shell has its own stylesheet (shell.css); this is about the legacy base.
    const css = withoutComments(legacy);
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);
    const leftovers = selectors.filter((selector) => /\.sidebar|\.global-topbar|\.global-search|\.app-shell--sidebar-collapsed|\.auth-logout|\.skip-link/.test(selector));
    expect(leftovers).toEqual([]);
    expect(count(css, /--mf-sidebar-width\s*:/g)).toBe(1);
    expect(count(css, /--mf-topbar-height\s*:/g)).toBe(1);
    expect(css).toMatch(/--mf-sidebar-width:\s*0px;/);
    expect(css).toMatch(/--mf-topbar-height:\s*48px;/);
  });

  it("has no styles left for the replaced Overzicht parts", () => {
    // Slice 3: status board, tiles, action inbox and the old running-task card are gone from the markup.
    const css = withoutComments(everywhere);
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);
    const leftovers = selectors.filter((selector) => /\.(?:overview-status-board|overview-signal|overview-inbox|overview-active-task|overview-context-placeholder|studio-lifecycle|studio-overview(?!__saving)|button--primary)/.test(selector));
    expect(leftovers).toEqual([]);
  });

  it("has no styles left for the replaced Verwerking parts", () => {
    // Slice 4: the header strip, the readiness strip, the queue rows and the verification and result lists are gone from the markup.
    const css = withoutComments(everywhere);
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);
    const leftovers = selectors.filter((selector) => /\.(?:processing-live__(?:header|actions|online|offline)|processing-readiness|processing-queue-row|processing-row-list|processing-list|processing-more)(?![\w-])/.test(selector));
    expect(leftovers).toEqual([]);
  });

  it("has no styles left for the replaced Kwaliteit parts", () => {
    // Slice 5: the domain and filter bars, the title rows, the file table, the file view with its queue and context column and the old dossier head are gone from the markup.
    const css = withoutComments(everywhere);
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);
    // A listed block is caught with its `__element` and `--modifier` selectors; `block-other` and `blockother` are different blocks.
    const leftovers = selectors.filter((selector) => /\.(?:quality-domains|quality-info-row|quality-command-center|quality-mode-tabs|quality-media-kind|quality-quick-(?:btn|action-strip)|quality-toolbar|quality-active-(?:filters|collection)|quality-collection-(?:browser|group|groups|layout|more|empty)|quality-title-(?:list|row)|quality-focus-(?:layout|queue|context)|quality-all-media|quality-detail(?!__(?:recommendation|error|grid|path)(?![\w-]))|quality-verdict|quality-current-status|quality-decision-context|quality-ai-advisory|quality-row__score|quality-empty)(?![a-zA-Z0-9]|_(?!_)|-[\w])/.test(selector));
    expect(leftovers).toEqual([]);
  });

  it("has no styles left for the replaced Bibliotheek parts", () => {
    // Slice 6: the filter bar, the browser panel with its rows and poster cards, the list/detail panes, the mobile toolbar and the old search rows are gone from the markup.
    const css = withoutComments(everywhere);
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);
    // A listed block is caught with its `__element` and `--modifier` selectors; `library-workspace__media-detail` and
    // `browser-panel__stale-warning` are still classes of the detail components.
    const leftovers = selectors.filter((selector) => /\.(?:filter-bar|filter-status-btn|filter-field|filter-chip|filter-presets?|filter-preset-group|codec-pill|library-refinements|library-browser|media-poster|media-browser-grid|browser-panel(?!__stale-warning(?![\w-]))|library-view-switch|library-skeleton|library-workspace(?!__media-detail(?![\w-]))|mobile-detail-toolbar|library-search-(?:group|result)|quality-secondary-views|workflow-mode-switch__link|workspace--wide|table-empty--error)(?![a-zA-Z0-9]|_(?!_)|-[\w])/.test(selector));
    expect(leftovers).toEqual([]);
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ body: match[2]!, selectors: match[1]!.split(",").map((selector) => selector.trim()) }));
    // The library route no longer reserves grid rows for the former switch, filter bar and workspace.
    expect(rules.filter((rule) => rule.selectors.some((selector) => selector === ".dashboard--library" || selector === ".dashboard.dashboard--library") && /grid-template-rows/.test(rule.body))).toEqual([]);
    // The detail panel is flat: nothing is forced on it, and since slice 9 no panel has a fill, a gradient or a shadow.
    const panel = rules.filter((rule) => rule.selectors.some((selector) => selector === ".panel:where(:not(.detail-panel))" || selector === ".panel" || selector === ".detail-panel"));
    expect(panel.length).toBeGreaterThan(0);
    for (const rule of panel) expect(rule.body, rule.selectors.join(", ")).not.toMatch(/!important|gradient\(|box-shadow:\s*(?!none)|background:\s*var\(--ds-(?:raised|overlay)\)/);
  });

  it("has no styles left for the replaced Geschiedenis and Inzichten parts", () => {
    // Slice 7: the ledger header, filters, records and outcome badges, the view switch, the old export button and the
    // statistics hero, coverage orbit, skeleton and empty box are gone from the markup.
    const css = withoutComments(everywhere);
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);
    // A listed block is caught with its `__element` and `--modifier` selectors. `ledger-evidence`, `ledger-period`,
    // and `ledger-detail__grid` (the evidence) are still classes in the markup. De plank removed the search drawer's
    // `ledger-detail__header` (task 11).
    const leftovers = selectors.filter((selector) => /\.(?:ledger|ledger-record|ledger-outcome|ledger-detail-drawer|ledger-detail(?!__grid(?![\w-]))|workflow-mode-switch|export-button|stats-hero|stats-orbit|stats-skeleton|stats-empty)(?![a-zA-Z0-9]|_(?!_)|-[\w])/.test(selector));
    expect(leftovers).toEqual([]);
    // The classes that stay keep their rules.
    // Slice 8 took `.refresh-button` off this list: Instellingen was its last user and now uses `ds-button`.
    for (const kept of [".ledger-evidence", ".ledger-evidence__attempt", ".ledger-detail__grid", ".stats-panel", ".stats-trend", ".processing-task-pager"]) {
      expect(selectors.some((selector) => selector.split(",").some((part) => hasClass(part, kept))), kept).toBe(true);
    }
    // The guard matches the exact class: a modifier or an element of the block does not stand in for the block.
    expect(hasClass(".stats-panel--codec", ".stats-panel")).toBe(false);
    expect(hasClass(".stats-panel__head", ".stats-panel")).toBe(false);
    expect(hasClass(".stats-panelled", ".stats-panel")).toBe(false);
    expect(hasClass(".dashboard .stats-panel > header", ".stats-panel")).toBe(true);
    expect(hasClass(".stats-panel.is-open:hover", ".stats-panel")).toBe(true);
    // The ledger filters no longer stick under the top bar; nothing may put that back for the new filter row.
    const regie = withoutComments(read("src/components/LedgerWorkspaceRegie.css"));
    expect(regie).not.toMatch(/position:\s*(?:sticky|fixed)/);
    expect(regie).not.toMatch(/animation|transition|100vw/);
  });

  it("has no styles left for the replaced Instellingen parts", () => {
    // Slice 8: the settings header, task navigation, disclosures, cards and lists, the device profile, the preference
    // cards, the diagnostics, the automation and autopilot folds, the retry and pass lists and the operations console
    // are gone from the markup; their components now carry `ins-` classes from SettingsWorkspaceRegie.css.
    const css = withoutComments(everywhere);
    const selectors = [...css.matchAll(/(^|[{};])\s*([^{};@]+)\{/g)].map((match) => match[2]!);
    // A listed block is caught with its `__element` and `--modifier` selectors. `operations-error` (login screen)
    // is a different block and stays.
    const leftovers = selectors.filter((selector) => /\.(?:settings-(?:workspace|overview|task-nav|section-nav|disclosure|config-grid|grid|card|list|source-card|source-grid|code-block|code-list|metric-pills?|event-(?:list|row|kind|toggle)|about|reset)|device-profile|refresh-button|workspace-preferences|preference-(?:group|options)|integration-diagnostics|diagnostic-card|release-identity|automation-(?:administration|settings|presets?|custom-settings)|source-autopilot|quality-retries|encoder-passes|operations-(?:console|actions|kpis|disclosure|grid|card|list|dot|empty|status-list|note)|backup-restore|notification-(?:rule|toggle)|trend-chart)(?![a-zA-Z0-9]|_(?!_)|-[\w])/.test(selector));
    expect(leftovers).toEqual([]);
    // The four id rules that reordered the parts of "Bronnen & events" are gone: the markup carries the order.
    expect(selectors.filter((selector) => /#(?:sources|runtime|webhook-endpoints|webhook-activity)(?![\w-])/.test(selector))).toEqual([]);
    // Classes that other routes share keep their rules.
    for (const kept of [".panel", ".panel__header", ".panel__meta", ".panel__support", ".status-pill", ".detail-empty", ".operations-error", ".processing-manage-button", ".sr-only", ".sync-banner", ".dashboard--settings"]) {
      expect(selectors.some((selector) => selector.split(",").some((part) => hasClass(part, kept))), kept).toBe(true);
    }
    // No component of the screen still asks for a removed class.
    for (const file of ["SettingsWorkspace", "SettingsTaskNavigation", "AutomationAdministration", "AutomationSettings", "SourceAutopilotSettings", "QualityRetries", "EncoderPasses", "WorkspacePreferences", "ReleaseIdentity", "IntegrationDiagnostics", "OperationsConsole", "OperationalNotifications"]) {
      const classes = [...read(`src/components/${file}.tsx`).matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)].flatMap((match) => (match[1] ?? match[2]!).replace(/\$\{[^}]*\}/g, " ").split(/\s+/)).filter(Boolean);
      expect(classes.filter((name) => !/^(?:ins(?:-[\w-]+)?|ds-button(?:__label)?|sr-only)$/.test(name)), file).toEqual([]);
    }
    // The new stylesheet neither sticks nor moves, and hides the groups that are not chosen.
    const regie = withoutComments(read("src/components/SettingsWorkspaceRegie.css"));
    expect(regie).not.toMatch(/position:\s*(?:sticky|fixed)|animation|transition|100vw/);
    expect(regie).toMatch(/\.ins-group\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  });

  it("keeps bottom room for the phone navigation in compact density", () => {
    // The compact bottom padding may only apply where there is no bottom bar.
    const css = withoutComments(read("src/global.css"));
    const compact = [...css.matchAll(/html\[data-density="compact"\] \.dashboard\s*\{[^}]*\}/g)].map((match) => ({ index: match.index!, text: match[0] }));
    const withBottom = compact.filter((rule) => /padding-bottom/.test(rule.text));
    expect(withBottom).toHaveLength(1);
    const before = css.slice(0, withBottom[0]!.index);
    const lastMedia = before.lastIndexOf("@media");
    expect(before.slice(lastMedia)).toMatch(/^@media \(min-width: 781px\)\s*\{\s*$/);
  });

  it("keeps the shared rules that other routes still rely on", () => {
    // A cleanup once dropped these whole rules because one selector in their list had gone.
    const base = withoutComments(legacy);
    const css = withoutComments(everywhere);
    // No entrance animations on any route (audit of 29 Oct 2026, spec section 10). This guard stays in the legacy
    // base, with a higher weight than any rule of a part.
    // Slice 6 shortened this list by `.filter-bar` and `.library-workspace`, slice 7 by `.ledger-record`, slice 8 by
    // `.settings-workspace`; every other entry must stay.
    // Afwerking slice 5 removed `.overview-recent-imports li` with the recent-imports list of "Meer details".
    expect(base).toMatch(/\.app-shell :is\(\.dashboard > \*\)\s*\{\s*animation:\s*none;\s*\}/);
    expect(everywhere).not.toMatch(/overview-recent-imports|recent-import-pipeline/);
    // Slice 7 removed `.ledger-detail` and `.ledger-record` from this list and slice 8 `.settings-task-nav__item`
    // (Instellingen was its last user); the rule stays for Verwerking. Slice 9 moved it to the parts of Verwerking,
    // on the radius token.
    expect(withoutComments(read("src/components/ProcessingPartsRegie.css"))).toMatch(/\.app-shell :is\(\.processing-queue-pulse\)\s*\{\s*border-radius:\s*var\(--ds-radius\);\s*\}/);
    // The two rules that only named `.settings-task-nav__item` are gone with it; no empty `:is()` is left behind.
    expect(css).not.toMatch(/:is\(\s*\)|:where\(\s*\)/);
    expect(css).not.toContain("settings-task-nav");
    // Slice 9. What the base still has to do for every screen, and may not lose in a later cleanup:
    // the hidden attribute hides, whatever a component rule says about `display`;
    expect(base).toMatch(/\.app-shell \[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
    // "reduce motion" (system setting or the preference under Weergave) stops every animation and transition;
    expect(base).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{\s*animation-duration:\s*\.01ms\s*!important;/);
    expect(base).toMatch(/html\[data-motion="reduced"\] \*,[^{]*\{[^}]*animation-duration:\s*\.01ms\s*!important;[^}]*transition-duration:\s*\.01ms\s*!important;/);
    // the visually hidden text for assistive technology keeps its rule;
    expect(base).toMatch(/\.sr-only\s*\{[^}]*position:\s*absolute;[^}]*clip:\s*rect\(0, 0, 0, 0\);/);
    // and the dashboard stays the one vertical scroll owner from 781 px.
    expect(base).toMatch(/@media \(min-width: 781px\)\s*\{[\s\S]*?\.dashboard\s*\{[^}]*overflow-y:\s*auto\s*!important;/);
    // A collapsed disclosure of Verwerking keeps its content out of the layout, also against the grids inside it.
    const processing = withoutComments(read("src/components/ProcessingPartsRegie.css"));
    expect(processing).toMatch(/\.processing-submission:not\(\[open\]\) > :not\(summary\),[^{]*\{\s*display:\s*none;\s*\}/);
    expect(processing).toMatch(/\.processing-detail-group:not\(\[open\]\) > :not\(summary\)[^{]*\{\s*display:\s*none;\s*\}/);
  });
});

describe("cleanup after De plank (task 11)", () => {
  /** Every source file of the app, tests left out: a test may still name what must be gone. */
  const appSources: string[] = readdirSync(resolve(process.cwd(), "src"), { recursive: true }).map(String)
    .filter((name: string) => /\.(?:tsx?|css)$/.test(name) && !/^test[\\/]/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name: string) => `src/${name.split("\\").join("/")}`);
  const scripts = appSources.filter((path) => /\.tsx?$/.test(path)).map((path) => read(path));

  it("leaves nothing of the Nachtvenster shell in the source", () => {
    expect(appSources.length).toBeGreaterThan(100);
    const found = appSources.filter((path) => /Inspector|ds-micro|ambient|SignalStrip|data-lens|IBM Plex/.test(read(path)));
    expect(found).toEqual([]);
    for (const gone of ["src/components/ui/Inspector.tsx", "src/components/ui/nachtvenster.css", "src/components/ui/regiekamer.css"]) {
      expect(appSources, gone).not.toContain(gone);
    }
    const tokens = withoutComments(read("src/design/tokens.css"));
    expect(tokens).not.toMatch(/--ds-(?:strip|inspector|ambient-[\w-]+|strip-light|grain-fade|weight-light|text-micro)\s*:/);
  });

  // Raised from 428,000 for the Hybride v3 mockup pass (top bar icons, Bibliotheek tabs and side column, Verwerking hero),
  // and to 472,000 for its second pass (hero meter, dense cabinet, detail panel, Pauzeren, queue and conditions),
  // and to 478,000 for the details pass (lit cabinet spine, one-line caption, arrival motion, closed cover frame),
  // and to 492,000 for the material pass (cases with cap and label, the board, the meter rod, the steps rail, prints),
  // and to 500,000 for the finishing pass that makes the pages one whole (after removing every rule no code uses).
  // Since 23 Dec 2026 (the owner's decision) the budget counts the rules without comments: the build drops comments, and
  // counting them made every change shorten the reasons in the sheets. 452,912 bytes of rules then; the limit leaves
  // about 12 kB for new rules. It stays a ratchet: lower it when rules go, raise it only with a reason in this list.
  it("keeps all component CSS rules together under the 465,000 byte budget, comments not counted", () => {
    const bytes = componentSheets.filter((path) => !WALL_SHEETS.includes(path)).reduce((total, path) => total + new TextEncoder().encode(withoutComments(read(path).replace(/\r\n/g, "\n"))).length, 0);
    expect(bytes).toBeLessThan(465_000);
  });

  it("keeps De wand's sheets under 14,000 bytes", () => {
    const bytes = componentSheets.filter((path) => WALL_SHEETS.includes(path)).reduce((total, path) => total + readFileSync(resolve(process.cwd(), path)).length, 0);
    expect(bytes).toBeLessThan(14_000);
  });

  it("styles only classes that the markup uses in the part sheets", () => {
    // A class is used when a source names it literally, or when a template literal builds it from its static
    // prefix (`ds-spine--${size}` covers `ds-spine--main`).
    const prefixes = [...new Set(scripts.flatMap((source) => [...source.matchAll(/`[^`]*`/g)].flatMap((literal) => [...literal[0].matchAll(/([a-z][\w-]*-)\$\{/g)].map((match) => match[1]!))))];
    const named = (name: string): boolean => {
      const pattern = new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
      return scripts.some((source) => pattern.test(source)) || prefixes.some((prefix) => name.startsWith(prefix));
    };
    const unused: string[] = [];
    for (const path of PART_SHEETS) {
      const classes = new Set(selectorsOf(withoutComments(read(path))).flatMap((selector) => [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1]!)));
      for (const name of classes) if (!named(name)) unused.push(`${path}: .${name}`);
    }
    expect(unused).toEqual([]);
  });
});
