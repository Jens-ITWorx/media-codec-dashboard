// Dutch names for the webhook event types of Sonarr and Radarr. The server stores the type as
// the source sent it (or "unknown" when the payload has none), so the lookup ignores casing and
// a type this list does not know gets a neutral wording with its token in brackets.

const EVENT_LABELS = new Map<string, string>([
  ["applicationupdate", "Applicatie bijgewerkt"],
  ["download", "Bestand geïmporteerd"],
  ["episodefiledelete", "Afleveringsbestand verwijderd"],
  ["episodefileimport", "Afleveringsbestand geïmporteerd"],
  ["grab", "Download gestart"],
  ["health", "Gezondheidsmelding"],
  ["healthrestored", "Gezondheid hersteld"],
  ["import", "Bestand geïmporteerd"],
  ["manualinteractionrequired", "Handmatige actie nodig"],
  ["movieadded", "Film toegevoegd"],
  ["moviedelete", "Film verwijderd"],
  ["moviefiledelete", "Filmbestand verwijderd"],
  ["moviefileimport", "Filmbestand geïmporteerd"],
  ["rename", "Bestand hernoemd"],
  ["seriesadd", "Serie toegevoegd"],
  ["seriesdelete", "Serie verwijderd"],
  ["test", "Testbericht"],
]);

export const UNKNOWN_SOURCE_EVENT = "Ander bronbericht";
export const MISSING_SOURCE_EVENT = "Geen eventtype meegeleverd";

/** An unmapped type keeps its token in brackets: the views that show it are diagnostic. */
export function sourceEventLabel(eventType: string | null | undefined): string {
  const raw = typeof eventType === "string" ? eventType.trim() : "";
  if (raw === "" || raw.toLowerCase() === "unknown") return MISSING_SOURCE_EVENT;
  return EVENT_LABELS.get(raw.toLowerCase()) ?? `${UNKNOWN_SOURCE_EVENT} (${raw})`;
}
