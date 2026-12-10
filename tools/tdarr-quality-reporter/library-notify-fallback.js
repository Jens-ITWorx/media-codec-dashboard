// media-fidelity-library-notify-fallback-2026.27
// Reached only through the error edge of a Sonarr/Radarr notify step, which runs
// after the replacement was verified and confirmed. A notify failure must not turn
// that finished conversion into a Tdarr error: the library picks the new file up
// at its next scan and the dashboard closes the handoff once it does.
module.exports = async (args) => {
  args.jobLog("Sonarr/Radarr kon niet worden gemeld; de vervanging is al bevestigd en vastgelegd. De bibliotheek neemt het nieuwe bestand op bij de volgende scan.");
  return { outputFileObj: args.inputFileObj, outputNumber: 1, variables: args.variables };
};
