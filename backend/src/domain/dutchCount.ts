/** "1 bestand", "0 bestanden", "2 bestanden": Dutch uses the singular only for exactly one. */
export function countWords(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** The handoff detail when a failed Tdarr write turned out to have reached every target anyway. */
export function recoveredDeliveryDetail(confirmed: number): string {
  const targets = confirmed === 1 ? "het doel is" : `alle ${confirmed} doelen zijn`;
  return `Tdarr-write gaf een fout terug, maar ${targets} daarna als queued/processing waargenomen; levering bewijsgebaseerd hersteld.`;
}
