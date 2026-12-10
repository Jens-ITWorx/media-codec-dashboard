const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const lf = require("./install-preservation-flow");

// A Windows checkout with core.autocrlf gives every file CRLF line endings.
function crlfCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdarr-crlf-"));
  fs.mkdirSync(path.join(dir, "fixtures"));
  for (const name of [...fs.readdirSync(__dirname).filter(file => file.endsWith(".js")), ...fs.readdirSync(path.join(__dirname, "fixtures")).map(file => path.join("fixtures", file))]) {
    fs.writeFileSync(path.join(dir, name), fs.readFileSync(path.join(__dirname, name), "utf8").replace(/\r?\n/g, "\r\n"));
  }
  return dir;
}

test("a CRLF checkout installs the same LF node code", t => {
  const dir = crlfCopy();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const crlf = require(path.join(dir, "install-preservation-flow.js"));
  const base = fs.readFileSync(path.join(__dirname, "fixtures", "adaptive-base-2026.30.js"), "utf8").replace(/\r\n/g, "\n");
  const install = api => api.installAdaptiveRetryHook(api.installAttachmentGuard(api.useGpuVmafForQualitySearch(api.useNvdecForQualitySearch(base, "test"), "test"), "test"), "test");
  const fromCrlf = install(crlf);
  assert.equal(fromCrlf.includes("\r"), false);
  assert.equal(fromCrlf, install(lf));
  // An already installed node is recognised, not rewritten.
  assert.equal(crlf.installAdaptiveRetryHook(fromCrlf, "test"), fromCrlf);
});
