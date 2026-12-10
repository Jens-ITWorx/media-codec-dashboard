// media-fidelity-completion-2026.13
// The installer prepends the quality reporter's transport helpers for standalone Tdarr execution.
module.exports = async (args) => {
  const fs = require("fs");
  const user = args.variables?.user || {};
  const finish = outputNumber => ({ outputFileObj: args.inputFileObj, variables: args.variables, outputNumber });
  try {
    const payload = JSON.parse(user.media_fidelity_pending_result || "null");
    if (!payload || payload.state !== "processing" || !payload.externalRunId) throw new Error("Missing verified pending result");
    const outputPath = args.inputFileObj?._id;
    if (!outputPath) throw new Error("Replacement path is missing");
    const stat = await fs.promises.stat(outputPath);
    if (stat.size !== payload.outputSizeBytes) throw new Error("Replaced file size differs from verified output");
    const endpoint = new URL(fs.readFileSync("/app/configs/vmaf-tools/media-fidelity-webhook-url", "utf8").trim());
    const secret = fs.readFileSync("/app/configs/vmaf-tools/media-fidelity-webhook-secret", "utf8").trim();
    await postJsonWithRetry(endpoint, secret, JSON.stringify({ ...payload, outputPath, state: "completed", completedAt: new Date().toISOString() }));
    delete user.media_fidelity_pending_result;
    args.jobLog("Media Fidelity replacement confirmed and recorded.");
    return finish(1);
  } catch (error) {
    user.media_fidelity_failure_recorded = "false";
    user.media_fidelity_failure_code = "replacement-confirmation-failed";
    user.media_fidelity_failure_stage = "Replacement confirmation";
    user.media_fidelity_failure_retryable = "false";
    user.media_fidelity_failure_detail = String(error.message).slice(-2000);
    args.jobLog(`Replacement confirmation failed: ${error.message}`);
    return finish(4);
  }
};
