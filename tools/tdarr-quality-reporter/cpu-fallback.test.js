const assert = require("node:assert/strict");
const test = require("node:test");

const { disableCpuEncodeFallback, hasNoCpuEncodeFallback } = require("./cpu-fallback");

// The fallback nodes as installed on the server before 2026.38 (same ids, names and values).
function fixture() {
  const setter = (id, name, value) => ({ id, name, pluginName: "setFlowVariable", inputsDB: { variable: "fallbackToCPUEncoding", value } });
  return {
    name: "test",
    flowPlugins: [
      setter("QXYPbzS2g", "Disable Fallback to CPU", "false"),
      setter("dW70GqibQ", "Disable Fallback to CPU", "false"),
      setter("aG5o49JhG", "Enable Fallback to CPU", "true"),
      setter("xrDfwVEve", "Disable Fallback to CPU", "false"),
      { id: "uhQU7A3rb", name: "Fallback to CPU enabled?", pluginName: "checkFlowVariable", inputsDB: { variable: "{{args.variables.user.fallbackToCPUEncoding}}", value: "true" } },
      { id: "adaptiveVmafCq97", pluginName: "customFunction", inputsDB: { code: "if (SVT_PASS) setUserVariable('fallbackToCPUEncoding', 'false');" } },
    ],
    flowEdges: [],
  };
}

test("the CPU re-encode after an NVENC error is switched off", () => {
  const flow = disableCpuEncodeFallback(fixture());
  const enable = flow.flowPlugins.find(plugin => plugin.id === "aG5o49JhG");
  assert.equal(enable.inputsDB.value, "false");
  assert.match(enable.name, /media-fidelity-no-cpu-fallback-2026\.38/);
  assert.equal(flow.flowPlugins.filter(plugin => plugin.inputsDB?.value === "true" && plugin.pluginName === "setFlowVariable").length, 0);
  assert.equal(hasNoCpuEncodeFallback(flow), true);
  assert.equal(hasNoCpuEncodeFallback(fixture()), false);
});

test("the upgrade is idempotent", () => {
  const once = disableCpuEncodeFallback(fixture());
  assert.deepEqual(disableCpuEncodeFallback(structuredClone(once)), once);
});

test("an unexpected fallback setup is refused", () => {
  const two = fixture();
  two.flowPlugins.push({ id: "x", name: "Enable Fallback to CPU", pluginName: "setFlowVariable", inputsDB: { variable: "fallbackToCPUEncoding", value: "true" } });
  assert.throws(() => disableCpuEncodeFallback(two), /not in the expected state/);
  const other = fixture();
  other.flowPlugins.find(plugin => plugin.id === "aG5o49JhG").inputsDB.value = "maybe";
  assert.throws(() => disableCpuEncodeFallback(other), /not in the expected state/);
  const viaCode = fixture();
  viaCode.flowPlugins.push({ id: "c", pluginName: "customFunction", inputsDB: { code: "setUserVariable('fallbackToCPUEncoding', 'true');" } });
  assert.throws(() => disableCpuEncodeFallback(viaCode), /not in the expected state/);
  assert.equal(hasNoCpuEncodeFallback(viaCode), false);
});
