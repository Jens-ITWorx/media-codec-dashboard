// media-fidelity-no-cpu-fallback-2026.38
// When an NVENC encode failed, the Flow re-encoded the whole file on the CPU
// with SVT-AV1 preset 10 ("Enable Fallback to CPU" before Begin Command, then
// "Fallback to CPU enabled?" on the Execute error). On the server that costs hours
// of CPU for a file whose GPU encode failed for a reason worth looking at, and
// the dashboard has recorded no such run since September. The enable node now
// sets the variable to false, so an NVENC error goes straight to the failure
// report and the source is kept; the planned SVT-AV1 pass is unaffected.
const noCpuFallbackMarker = "media-fidelity-no-cpu-fallback-2026.38";
const variable = "fallbackToCPUEncoding";

const fallbackSetters = flow => flow.flowPlugins.filter(plugin => plugin.pluginName === "setFlowVariable"
  && plugin.inputsDB?.variable === variable);
const codeEnables = flow => flow.flowPlugins.some(plugin => /setUserVariable\(\s*['"]fallbackToCPUEncoding['"]\s*,\s*['"]true['"]/
  .test(String(plugin.inputsDB?.code || "")));

function disableCpuEncodeFallback(flow) {
  const fail = () => { throw new Error(`${flow.name}: CPU fallback is not in the expected state`); };
  const setters = fallbackSetters(flow);
  const enabling = setters.filter(plugin => plugin.inputsDB.value !== "false");
  const marked = setters.filter(plugin => String(plugin.name || "").includes(noCpuFallbackMarker));
  if (codeEnables(flow) || enabling.length + marked.length !== 1) fail();
  const node = enabling[0] ?? marked[0];
  if (enabling.length === 1 && node.inputsDB.value !== "true") fail();
  node.name = `Disable Fallback to CPU (${noCpuFallbackMarker})`;
  node.inputsDB = { ...node.inputsDB, value: "false" };
  return flow;
}

function hasNoCpuEncodeFallback(flow) {
  const setters = fallbackSetters(flow);
  return !codeEnables(flow) && setters.length > 0 && setters.every(plugin => plugin.inputsDB.value === "false")
    && setters.filter(plugin => String(plugin.name || "").includes(noCpuFallbackMarker)).length === 1;
}

module.exports = { noCpuFallbackMarker, disableCpuEncodeFallback, hasNoCpuEncodeFallback };
