import { describe, expect, it } from "vitest";
import { tdarrFlowIdentity } from "../domain/tdarrFlowIdentity";

describe("redacted installed flow identity", () => {
  it("fingerprints canonical JSON and reads encode guards from the installed NVENC argument node", () => {
    const adaptiveCode = "private-credential-placeholder";
    const flow = { _id: "flow", flowPlugins: [
      { id: "adaptiveVmafCq97", inputsDB: { code: adaptiveCode } },
      { id: "encode-arguments", pluginName: "ffmpegCommandCustomArguments", inputsDB: {
        outputArguments: "-cq {{{args.variables.user.qual}}} -xerror -abort_on empty_output_stream",
      } },
      { id: "reportMediaFidelityQuality", inputsDB: { code: 'const REPORTER_VERSION = "2026.11";' } },
    ] };
    const identity = tdarrFlowIdentity(flow);
    expect(identity).toMatchObject({ id: "flow", reporterVersion: "2026.11", encodeFailureGuards: { xerror: true, emptyOutput: true } });
    expect(identity.adaptiveCodeSha256).not.toBeNull();
    expect(identity.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(identity)).not.toContain("private-credential-placeholder");
    expect(tdarrFlowIdentity({ flowPlugins: flow.flowPlugins, _id: flow._id })).toEqual(identity);
    expect(tdarrFlowIdentity({ ...flow, flowPlugins: flow.flowPlugins.slice(1) }).sha256).not.toBe(identity.sha256);
  });

  it("fails closed for missing, disabled, ambiguous, or conflicting argument nodes", () => {
    const adaptive = { id: "adaptiveVmafCq97", inputsDB: { code: "adaptive-code" } };
    const node = (outputArguments: string, fpEnabled?: boolean) => ({
      id: `encode-${outputArguments}`,
      pluginName: "ffmpegCommandCustomArguments",
      fpEnabled,
      inputsDB: { outputArguments },
    });
    const safeArguments = "-cq {{{args.variables.user.qual}}} -xerror -abort_on empty_output_stream";
    const flow = (plugins: Array<{ id: string; pluginName?: string; fpEnabled?: boolean; inputsDB?: { code?: string; outputArguments?: string } }>) =>
      tdarrFlowIdentity({ _id: "flow", flowPlugins: plugins });
    expect(flow([adaptive]).encodeFailureGuards).toEqual({ xerror: false, emptyOutput: false, emptyOutputExceptAttachments: false });
    expect(flow([adaptive, node(safeArguments, false)]).encodeFailureGuards).toEqual({ xerror: false, emptyOutput: false, emptyOutputExceptAttachments: false });
    expect(flow([adaptive, node(safeArguments), node(safeArguments)]).encodeFailureGuards).toEqual({ xerror: false, emptyOutput: false, emptyOutputExceptAttachments: false });

    for (const invalid of [
      "-cq {{{args.variables.user.qual}}} -noxerror -abort_on empty_output_stream",
      "-cq {{{args.variables.user.qual}}} -xerror -abort_on empty_output -abort_on empty_output_stream",
      "-cq {{{args.variables.user.qual}}} -xerrorish -abort_on empty_output_streamx",
    ]) {
      expect(flow([adaptive, node(invalid)]).encodeFailureGuards).toEqual({ xerror: false, emptyOutput: false, emptyOutputExceptAttachments: false });
    }

    // The attachment-aware variable counts only together with the guard that sets it.
    const variableArguments = "-cq {{{args.variables.user.qual}}} -xerror {{{args.variables.user.media_fidelity_empty_output_guard}}}";
    const guardedAdaptive = { id: "adaptiveVmafCq97", inputsDB: { code: "adaptive-code\n// media-fidelity-attachment-guard-2026.28\nguard" } };
    expect(flow([guardedAdaptive, node(variableArguments)]).encodeFailureGuards).toEqual({ xerror: true, emptyOutput: true, emptyOutputExceptAttachments: true });
    expect(flow([adaptive, node(variableArguments)]).encodeFailureGuards).toEqual({ xerror: false, emptyOutput: false, emptyOutputExceptAttachments: false });
    expect(flow([guardedAdaptive, node(`${variableArguments} -abort_on empty_output_stream`)]).encodeFailureGuards).toEqual({ xerror: false, emptyOutput: false, emptyOutputExceptAttachments: false });
    expect(flow([guardedAdaptive, node(safeArguments)]).encodeFailureGuards).toEqual({ xerror: true, emptyOutput: true, emptyOutputExceptAttachments: false });

    const disabledAdaptive = flow([{ ...adaptive, fpEnabled: false }, node(safeArguments)]);
    expect(disabledAdaptive).toMatchObject({ adaptiveCodeSha256: null, encodeFailureGuards: { xerror: false, emptyOutput: false, emptyOutputExceptAttachments: false } });
  });

  it("requires the SVT-AV1 pass arguments to stop on errors with the same empty-stream guard", () => {
    const passAdaptive = { id: "adaptiveVmafCq97", inputsDB: { code: "adaptive\n// media-fidelity-encoder-pass-2026.31\n// media-fidelity-attachment-guard-2026.28" } };
    const nvenc = { id: "nvenc", pluginName: "ffmpegCommandCustomArguments", inputsDB: { outputArguments: "-cq {{{args.variables.user.qual}}} -xerror {{{args.variables.user.media_fidelity_empty_output_guard}}}" } };
    const svt = (outputArguments: string) => ({ id: "mediaFidelitySvtArguments", pluginName: "ffmpegCommandCustomArguments", inputsDB: { outputArguments } });
    const safe = "-crf {{{args.variables.user.qual}}} -preset 6 -svtav1-params lp=4 -fps_mode:v passthrough -xerror {{{args.variables.user.media_fidelity_empty_output_guard}}}";
    const identity = (plugins: Array<{ id: string; pluginName?: string; inputsDB?: { code?: string; outputArguments?: string } }>) => tdarrFlowIdentity({ _id: "flow", flowPlugins: plugins });
    expect(identity([passAdaptive, nvenc, svt(safe)])).toMatchObject({ encodeFailureGuards: { xerror: true, emptyOutputExceptAttachments: true }, encoderPass: true });
    expect(identity([passAdaptive, nvenc])).toMatchObject({ encodeFailureGuards: { xerror: true }, encoderPass: false });
    for (const unsafe of [safe.replace(" -xerror", ""), safe.replace(" {{{args.variables.user.media_fidelity_empty_output_guard}}}", ""), `${safe} -noxerror`]) {
      expect(identity([passAdaptive, nvenc, svt(unsafe)])).toMatchObject({ encodeFailureGuards: { xerror: false }, encoderPass: false });
    }
    const withoutPassCode = { id: "adaptiveVmafCq97", inputsDB: { code: "adaptive\n// media-fidelity-attachment-guard-2026.28" } };
    expect(identity([withoutPassCode, nvenc, svt(safe)])).toMatchObject({ encodeFailureGuards: { xerror: false }, encoderPass: false });
  });
});
