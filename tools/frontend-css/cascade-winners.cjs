// Cascade-equivalence check for two stylesheets. For every (at-rule context,
// single selector, property) only the last declaration of the highest importance
// can ever apply; every other declaration for that key is always beaten by it on
// exactly the same elements. If the ordered list of these winners (plus all
// non-style at-rules) is identical, both stylesheets style every DOM state alike.
// Usage (repo root): node tools/frontend-css/cascade-winners.cjs <a.css> <b.css>
// Exit code 0 when equivalent, 1 otherwise. Values a browser may not support are
// not modelled; use it for refactors that move or drop declarations, not for
// value changes.
const fs = require("node:fs");
const path = require("node:path");
const postcss = require(require.resolve("postcss", { paths: [path.join(process.cwd(), "node_modules"), path.join(process.cwd(), "frontend", "node_modules")] }));

const splitSelectors = (selector) => {
  const out = []; let depth = 0; let quote = null; let cur = "";
  for (const ch of selector) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[") depth += 1;
    if (ch === ")" || ch === "]") depth -= 1;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.replace(/\s+/g, " ").replace(/\s*([>+~])\s*/g, "$1").trim());
};
const OPAQUE = /^(-\w+-)?(keyframes|font-face|property|counter-style|page|font-feature-values|import|charset|layer)$/i;

function winners(file) {
  const root = postcss.parse(fs.readFileSync(file, "utf8"));
  const entries = []; // { pos, text } for opaque at-rules
  const best = new Map(); // key -> { pos, important, value }
  let pos = 0;
  const visit = (container, context) => {
    for (const node of container.nodes ?? []) {
      if (node.type === "atrule") {
        if (OPAQUE.test(node.name)) { entries.push({ pos: pos++, text: node.toString().replace(/\s+/g, " ") }); continue; }
        visit(node, `${context}@${node.name.toLowerCase()} ${node.params.replace(/\s+/g, " ").trim()}|`);
      } else if (node.type === "rule") {
        const selectors = splitSelectors(node.selector);
        for (const decl of node.nodes.filter((n) => n.type === "decl")) {
          const p = pos++;
          for (const sel of selectors) {
            const key = `${context}${sel}\u0000${decl.prop.toLowerCase()}`;
            const prev = best.get(key);
            if (!prev || decl.important || !prev.important) best.set(key, { pos: p, important: decl.important, value: decl.value.replace(/\s+/g, " ").trim(), key });
          }
        }
        visit(node, `${context}${node.selector}{`); // nested rules, if any
      }
    }
  };
  visit(root, "");
  // A longhand winner followed by a same-key shorthand winner of at least equal
  // importance can never apply either (padding-right under a later padding).
  const SHORTHANDS = ["padding", "margin", "inset", "overflow"];
  for (const [key, w] of best) {
    const [ctxSel, prop] = key.split("\u0000");
    const short = SHORTHANDS.find((s) => prop.startsWith(`${s}-`));
    const cover = short && best.get(`${ctxSel}\u0000${short}`);
    if (cover && cover.pos > w.pos && (cover.important || !w.important)) best.delete(key);
  }
  const list = [...best.values()].map((w) => ({ pos: w.pos, text: `${w.key.replace("\u0000", " :: ")}: ${w.value}${w.important ? " !important" : ""}` }));
  return [...list, ...entries].sort((a, b) => a.pos - b.pos || (a.text < b.text ? -1 : 1)).map((e) => e.text);
}

const [a, b] = [winners(process.argv[2]), winners(process.argv[3])];
const setA = new Set(a), setB = new Set(b);
const onlyA = a.filter((x) => !setB.has(x)), onlyB = b.filter((x) => !setA.has(x));
// Per property family: the cascade only ever compares declarations of one
// property and its shorthand/longhand relatives, so order within that family is
// what must match. Families are deliberately coarse (more conservative).
const family = (line) => {
  const prop = line.includes(" :: ") ? line.split(" :: ")[1].split(":")[0] : "@opaque";
  if (prop.startsWith("--")) return prop;
  if (["top", "right", "bottom", "left"].includes(prop)) return "inset";
  if (/^(align|justify|place)-/.test(prop)) return "place";
  if (/^(row-gap|column-gap|gap)$/.test(prop)) return "gap";
  return prop.split("-")[0];
};
const byFamily = (list) => { const m = new Map(); for (const x of list) { const f = family(x); (m.get(f) ?? m.set(f, []).get(f)).push(x); } return m; };
const fa = byFamily(a), fb = byFamily(b);
const familyDiffs = [...new Set([...fa.keys(), ...fb.keys()])].filter((f) => JSON.stringify(fa.get(f)) !== JSON.stringify(fb.get(f)));
const equivalent = onlyA.length === 0 && onlyB.length === 0 && familyDiffs.length === 0;
console.log(JSON.stringify({ equivalent, winnersA: a.length, winnersB: b.length, onlyA: onlyA.slice(0, 10), onlyB: onlyB.slice(0, 10), families: fa.size, familiesWithOrderDifference: familyDiffs }, null, 1));
process.exitCode = equivalent ? 0 : 1;
