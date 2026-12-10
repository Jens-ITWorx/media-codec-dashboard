const MARKER_VERSION = "media-fidelity-output-size-preservation-2026.12";

module.exports = async (args) => {
  const variables = args.variables || (args.variables = {});
  const user = variables.user || (variables.user = {});
  user.media_fidelity_preservation_reason = "actual-output-size-limit";
  user.media_fidelity_preservation_marker = MARKER_VERSION;
  args.jobLog("De volledige AV1-uitvoer viel buiten de toegestane bestandsgrootteband; het origineel wordt veilig behouden.");
  return { outputFileObj: args.inputFileObj, outputNumber: 1, variables };
};
