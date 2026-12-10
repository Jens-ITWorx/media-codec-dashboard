export type PlaybackCompatibility = {
  status: "hdr10-base" | "dolby-vision-only" | "review" | "not-assessed" | "not-dolby-vision";
  label: string;
  summary: string;
  profile: number | null;
  compatibilityId: number | null;
  baseLayerPresent: number | null;
};

/** Playback policy for HDR10 devices. Never infer a fallback from PQ tags alone. */
export function classifyPlaybackCompatibility(raw: Record<string, unknown>): PlaybackCompatibility {
  const integer = (v: unknown) => typeof v === "number" && Number.isInteger(v) ? v : null;
  const profile = integer(raw.dovi_profile);
  const compatibilityId = integer(raw.dovi_bl_signal_compatibility_id);
  const baseLayerPresent = integer(raw.dovi_bl_present_flag);
  const result = (status: PlaybackCompatibility["status"], label: string, summary: string): PlaybackCompatibility => ({ status, label, summary, profile, compatibilityId, baseLayerPresent });
  if (raw.playback_metadata_version !== 1) return result("not-assessed", "Afspelen nog niet beoordeeld", "Dit rapport bevat nog geen gecontroleerde Dolby Vision-profielgegevens. Een nieuwe bronanalyse is nodig.");
  if (raw.dovi_metadata_conflict === true) return result("review", "Dolby Vision-gegevens tegenstrijdig", "Controleer het profiel en de basislaag; dit is geen bewezen reden om de bron te vervangen.");
  if (raw.dolby_vision === false && profile === null && compatibilityId === null) return result("not-dolby-vision", "Geen Dolby Vision aangetroffen", "De bronanalyse vond geen Dolby Vision. Dit is geen algemene garantie voor alle afspeelapparaten.");
  if (raw.dolby_vision !== true) return result("review", "Afspelen handmatig controleren", "De Dolby Vision-identificatie is onvolledig of tegenstrijdig.");
  if (profile === 5 && compatibilityId === 0 && baseLayerPresent === 1 && raw.dovi_el_present_flag === 0 && raw.codec === "hevc" && raw.bit_depth === 10 && !raw.probe_error) return result("dolby-vision-only", "Vervangen: Dolby Vision zonder HDR10", "Dolby Vision-profiel 5 heeft geen HDR10-basislaag. Voor jouw HDR10-apparaten is een HDR10(+)- of SDR-versie nodig; metadata verwijderen herstelt de kleuren niet.");
  const hdr10Profile = (profile === 7 && compatibilityId === 6) || (profile === 8 && compatibilityId === 1);
  if (hdr10Profile && raw.codec === "hevc" && raw.bit_depth === 10 && !raw.probe_error && ((profile === 7 && raw.dovi_el_present_flag === 1) || (profile === 8 && raw.dovi_el_present_flag === 0)) && baseLayerPresent === 1 && raw.color_transfer === "smpte2084" && raw.color_primaries === "bt2020" && Number(raw.bit_depth) >= 10) return result("hdr10-base", "HDR10-basislaag beschikbaar", "Deze Dolby Vision-bron heeft een bruikbare HDR10-basislaag. AV1 blijft afhankelijk van kwaliteits- en ruimtewinstmetingen; behoud van Dolby Vision of HDR10+ wordt niet beloofd.");
  return result("review", "HDR10-fallback nog niet bevestigd", "De profiel- of kleurgegevens bewijzen geen veilige HDR10-basislaag. Eerst controleren, niet automatisch vervangen.");
}
