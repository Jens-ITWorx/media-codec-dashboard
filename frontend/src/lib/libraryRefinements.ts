import type { DashboardFilters } from "./types";
export const LIBRARY_FACETS = {
  resolution: { label: "Resolutie", options: { all:"Alle resoluties", "2160p":"2160p / 4K", "1080p":"1080p", "720p":"720p", sd:"SD", other:"Andere resolutie", unknown:"Resolutie onbekend" } },
  hdr: { label: "Dynamisch bereik", options: { all:"Alle formaten", sdr:"SDR", hdr10:"HDR10", hdr10_plus:"HDR10+", dolby_vision:"Dolby Vision", hlg:"HLG", unknown:"HDR onbekend" } },
  workflow: { label: "Verwerkingsstatus", options: { all:"Alle werkstromen", "assessment-pending":"Analyse nodig", "source-review":"Bron beoordelen", "ready-to-encode":"Klaar voor omzetting", processing:"In verwerking", "av1-existing":"AV1 aanwezig", "qc-pending":"Wacht op kwaliteitsbewijs", verified:"Geverifieerd", preserved:"Bewust behouden", "qc-failed":"Afgekeurd bij kwaliteitscontrole", exception:"Uitzondering", unknown:"Status onbekend" } },
  imported: { label: "Importbewijs", options: { all:"Alle imports", known:"Importdatum bekend", unknown:"Importdatum onbekend" } },
  playback: { label: "Afspeelcompatibiliteit", options: { all:"Alle statussen", "hdr10-base":"HDR10-basislaag bevestigd", "dolby-vision-only":"Alleen Dolby Vision", review:"Profiel controleren", "not-assessed":"Nog niet beoordeeld", "not-dolby-vision":"Geen Dolby Vision aangetroffen", unknown:"Compatibiliteit onbekend" } },
  sourceDecision: { label: "Bronkwaliteitsbesluit", options: { all:"Alle besluiten", "replace-source":"Bron vervangen", "source-upgrade-optional":"Bronverbetering optioneel", "ready-for-av1":"Klaar voor AV1-analyse", processing:"In verwerking", retained:"Bron behouden", "av1-verified":"AV1 geverifieerd", "verification-pending":"Wacht op verificatie", "manual-review":"Handmatige controle", "av1-present":"AV1 aanwezig", unknown:"Besluit onbekend" } },
} as const;
export const LIBRARY_DATE_FIELDS = { importedFrom:"Geïmporteerd vanaf (UTC)", importedTo:"Tot en met (UTC)" } as const;
export const REFINEMENT_KEYS = [...Object.keys(LIBRARY_FACETS), ...Object.keys(LIBRARY_DATE_FIELDS)] as Array<keyof LibraryRefinements>;
export type LibraryRefinements = { [K in keyof typeof LIBRARY_FACETS]?: keyof (typeof LIBRARY_FACETS)[K]["options"] } & { importedFrom?: string; importedTo?: string };
export function appendLibraryRefinements(params: URLSearchParams, filters: LibraryRefinements) {
  for (const key of REFINEMENT_KEYS) if (filters[key] && filters[key] !== "all") params.set(key, filters[key]!);
}
export function parseLibraryRefinements(params: URLSearchParams): LibraryRefinements {
  const result: Record<string,string> = {};
  for (const [key, facet] of Object.entries(LIBRARY_FACETS)) { const value = params.get(key); if (value && value !== "all" && Object.hasOwn(facet.options, value)) result[key] = value; }
  for (const key of Object.keys(LIBRARY_DATE_FIELDS)) { const value = params.get(key); if (value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value) result[key] = value; }
  return result as LibraryRefinements;
}
export function activeLibraryRefinements(filters: LibraryRefinements) {
  return REFINEMENT_KEYS.filter(key => filters[key] && filters[key] !== "all").map(key => {
    const facet = LIBRARY_FACETS[key as keyof typeof LIBRARY_FACETS];
    return { key: key as keyof DashboardFilters, label: facet?.label ?? LIBRARY_DATE_FIELDS[key as keyof typeof LIBRARY_DATE_FIELDS], value: facet ? (facet.options as Record<string,string>)[filters[key]!] ?? filters[key]! : filters[key]! };
  });
}
