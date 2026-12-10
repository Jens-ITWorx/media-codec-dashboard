// Read-only Flow identity. No full Flow code, URLs, media paths or secrets in output.
const crypto = require("node:crypto");
const { isReady, hasSafeEncodeFailureHandling } = require("./install-preservation-flow");
const targetIds = ["bequhz1o2", "NzQmKUeXg"];
const diagnosticVersion = "tdarr-flow-contract-diagnostic-2026.10";
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}
function fingerprint(value) {
  return crypto.createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
function inspectFlowContract(flow) {
  const plugins = flow.flowPlugins || [];
  const adaptiveCode = plugins.find(node => node.id === "adaptiveVmafCq97")?.inputsDB?.code || "";
  const reporterCode = plugins.find(node => node.id === "reportMediaFidelityQuality")?.inputsDB?.code || "";
  const reporterVersion = reporterCode.match(/const REPORTER_VERSION\s*=\s*["']([^"']+)["']/)?.[1] || null;
  const adaptiveMarkers = [...new Set(adaptiveCode.match(/media-fidelity-[a-z0-9-]+-2026\.\d+/g) || [])].sort();
  return {
    id: flow._id,
    sha256: fingerprint(flow),
    fingerprintAlgorithm: "sha256-canonical-json-v1",
    diagnosticVersion,
    readyForCurrentInstaller: isReady(flow),
    stopsOnEncodeErrorAndEmptyStream: hasSafeEncodeFailureHandling(flow),
    reporterVersion,
    adaptiveMarkers,
    nodes: ["adaptiveVmafCq97", "validateAv1HdrMetadata", "reportMediaFidelityQuality", "reportMediaFidelityCompletion", "reportMediaFidelityFailure"].map(id => {
      const plugin = plugins.find(node => node.id === id);
      return { id, enabled: Boolean(plugin && plugin.fpEnabled !== false), codeSha256: plugin ? fingerprint(plugin.inputsDB?.code || "") : null };
    }),
  };
}
async function main() {
  const baseUrl = process.argv.find(value => value.startsWith("--url="))?.slice(6).replace(/\/$/, "");
  if (!baseUrl) throw new Error("Usage: node inspect-flow-contract.js --url=http://tdarr:8265");
  const response = await fetch(`${baseUrl}/api/v2/cruddb`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { collection: "FlowsJSONDB", mode: "getAll" } }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Flow read returned HTTP ${response.status}`);
  const all = await response.json();
  if (!Array.isArray(all)) throw new Error("Unrecognized Flow response");
  const flows = all.filter(flow => targetIds.includes(flow._id));
  if (flows.length !== targetIds.length) throw new Error("Expected both managed Flows");
  console.log(JSON.stringify({ observedAt: new Date().toISOString(), flows: flows.map(inspectFlowContract) }, null, 2));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { fingerprint, inspectFlowContract };
