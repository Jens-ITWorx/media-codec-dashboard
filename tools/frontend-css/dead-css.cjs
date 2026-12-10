#!/usr/bin/env node
// Usage (repo root): node tools/frontend-css/dead-css.cjs frontend [--apply]
// Finds CSS selectors whose classes never occur in the frontend source and,
// with --apply, removes exactly those selectors (whole rules when all go).
// Conservative: a class counts as used when it appears as a whole word anywhere
// in source, or when a template-literal prefix (e.g. `tone--${x}`) could build it.
const fs = require("node:fs");
const path = require("node:path");
const postcss = require(require.resolve("postcss", { paths: [path.join(process.cwd(), "node_modules")] }));

const root = process.argv[2];
const apply = process.argv.includes("--apply");
const walk = (dir, out = []) => {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) { if (name !== "node_modules" && name !== "dist") walk(full, out); }
    else out.push(full);
  }
  return out;
};
const files = walk(path.join(root, "src"));
const sourceFiles = files.filter((f) => /\.(tsx?|jsx?)$/.test(f) && !/[\\/]test[\\/]/.test(f));
const testFiles = files.filter((f) => /[\\/]test[\\/]/.test(f));
const cssFiles = files.filter((f) => f.endsWith(".css"));
const source = sourceFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n") + fs.readFileSync(path.join(root, "index.html"), "utf8");
const tests = testFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");

const words = new Set(source.match(/[A-Za-z0-9_-]+/g));
// Template literal pieces right before ${...}: `foo--${`, also "foo-" + x.
const prefixes = new Set();
for (const m of source.matchAll(/([A-Za-z0-9_-]+)\$\{/g)) prefixes.add(m[1]);
for (const m of source.matchAll(/["'`]([A-Za-z0-9_-]+-)["'`]\s*\+/g)) prefixes.add(m[1]);
const classUsed = (cls) => words.has(cls) || [...prefixes].some((p) => cls.startsWith(p));

const classesIn = (selector) => [...selector.matchAll(/\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g)].map((m) => m[1]);
// Classes inside functional pseudo-classes (:is/:where/:not/:has/...) may sit next
// to live alternatives or negate a match; removing the selector would change styling.
const insideFunctional = (selector) => { let depth = 0; let out = ""; for (let i = 0; i < selector.length; i += 1) { const ch = selector[i]; if (ch === "(") depth += 1; if (depth > 0) out += ch; if (ch === ")") depth -= 1; } return new Set(classesIn(out)); };
const report = { files: {}, removedSelectors: 0, removedRules: 0, bytesBefore: 0, bytesAfter: 0, testOnly: new Set() };

for (const file of cssFiles) {
  const css = fs.readFileSync(file, "utf8");
  report.bytesBefore += css.length;
  const ast = postcss.parse(css, { from: file });
  const dead = [];
  ast.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes/i.test(rule.parent.name)) return;
    const selectors = rule.selectors;
    const keep = selectors.filter((sel) => {
      const classes = classesIn(sel);
      const guarded = insideFunctional(sel);
      const missing = classes.filter((c) => !classUsed(c));
      if (missing.some((c) => guarded.has(c))) return true;
      if (missing.length && missing.some((c) => tests.includes(c))) missing.forEach((c) => report.testOnly.add(c));
      return missing.length === 0;
    });
    if (keep.length === selectors.length) return;
    dead.push({ line: rule.source.start.line, removed: selectors.filter((s) => !keep.includes(s)) });
    report.removedSelectors += selectors.length - keep.length;
    if (keep.length === 0) { report.removedRules += 1; if (apply) rule.remove(); }
    else if (apply) rule.selectors = keep;
  });
  if (apply) {
    ast.walkAtRules((at) => { if (at.nodes && at.nodes.length === 0 && /media|supports|container/i.test(at.name)) at.remove(); });
    const out = ast.toString();
    fs.writeFileSync(file, out);
    report.bytesAfter += out.length;
  } else report.bytesAfter += css.length;
  if (dead.length) report.files[path.relative(root, file)] = { rules: dead.length, sample: dead.slice(0, 3).map((d) => `${d.line}: ${d.removed.join(", ").slice(0, 90)}`) };
}
report.testOnly = [...report.testOnly];
console.log(JSON.stringify(report, null, 1));
