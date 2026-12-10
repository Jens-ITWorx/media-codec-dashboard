import { createHash } from "node:crypto";

type Flow = { _id: string; flowPlugins: Array<{
  id: string;
  pluginName?: string;
  fpEnabled?: boolean;
  inputsDB?: { code?: string; outputArguments?: string };
}> };
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
}
function sha(value: unknown): string { return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); }

/** Identity and declared flags only: neither code nor embedded secrets escape. */
export function tdarrFlowIdentity(flow: Flow) {
  const code = (id: string) => flow.flowPlugins.find(node => node.id === id && node.fpEnabled !== false)?.inputsDB?.code ?? null;
  const adaptive = code("adaptiveVmafCq97");
  const reporter = code("reportMediaFidelityQuality");
  const argumentNodes = flow.flowPlugins.filter(node => node.pluginName === "ffmpegCommandCustomArguments"
    && /(?:^|\s)-cq\s+\{/.test(node.inputsDB?.outputArguments ?? ""));
  const outputArguments = argumentNodes.length === 1 && argumentNodes[0]!.fpEnabled !== false
    ? argumentNodes[0]!.inputsDB?.outputArguments ?? ""
    : null;
  const argumentTokens = outputArguments?.trim().split(/\s+/).filter(Boolean) ?? [];
  const xerrorCount = argumentTokens.filter(token => token === "-xerror").length;
  const abortIndexes = argumentTokens.flatMap((token, index) => token === "-abort_on" ? [index] : []);
  // Either the literal empty-stream stop, or the attachment-aware variable that the
  // adaptive node's attachment guard sets on every run (empty only with attachments).
  const guardVariables = argumentTokens.filter(token => token.includes("media_fidelity_empty_output_guard")).length;
  const literalGuard = guardVariables === 0 && abortIndexes.length === 1 && argumentTokens[abortIndexes[0]! + 1] === "empty_output_stream";
  const variableGuard = abortIndexes.length === 0
    && guardVariables === 1 && argumentTokens.includes("{{{args.variables.user.media_fidelity_empty_output_guard}}}")
    && (adaptive?.includes("// media-fidelity-attachment-guard-2026.28") ?? false);
  // A planned SVT-AV1 pass has its own argument node; it must stop on errors with the same guard.
  const svtNodes = flow.flowPlugins.filter(node => node.id === "mediaFidelitySvtArguments");
  const svtTokens = svtNodes[0]?.inputsDB?.outputArguments?.trim().split(/\s+/).filter(Boolean) ?? [];
  const svtSafe = svtNodes.length === 0 || (svtNodes.length === 1 && svtTokens.filter(token => token === "-xerror").length === 1
    && !svtTokens.includes("-noxerror") && !svtTokens.includes("-abort_on")
    && svtTokens.filter(token => token.includes("media_fidelity_empty_output_guard")).length === (variableGuard ? 1 : 0)
    && /\/\/ media-fidelity-encoder-pass-2026\.3[123]\b/.test(adaptive ?? ""));
  const conflict = adaptive === null || outputArguments === null || argumentTokens.includes("-noxerror") || xerrorCount !== 1
    || !(literalGuard !== variableGuard) || !svtSafe;
  return {
    id: flow._id,
    sha256: sha(flow),
    fingerprintAlgorithm: "sha256-canonical-json-v1" as const,
    reporterVersion: reporter?.match(/const REPORTER_VERSION\s*=\s*["']([^"']+)["']/)?.[1] ?? null,
    adaptiveCodeSha256: adaptive == null ? null : sha(adaptive),
    encodeFailureGuards: { xerror: !conflict, emptyOutput: !conflict, emptyOutputExceptAttachments: !conflict && variableGuard },
    encoderPass: svtNodes.length === 1 && svtSafe,
  };
}
