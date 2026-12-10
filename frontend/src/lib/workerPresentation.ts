import type { ProcessingActiveWorker } from "./processingProjection";

export function workerPhase(worker: Pick<ProcessingActiveWorker, "type" | "stage">): string {
  if (/healthcheck/i.test(worker.type)) return "Bestandscontrole";
  const stage = worker.stage?.trim();
  if (!stage) return "Fase nog niet gemeld";
  if (/^scanning$|check.*file.*exists/i.test(stage)) return "Bronbestand controleren";
  if (/notify.*(?:sonarr|radarr|tv|movie)/i.test(stage)) return "Bibliotheek bijwerken";
  if (/adaptive|quality.*probe|sample.*encod/i.test(stage)) return "Proefencodes en kwaliteitsvergelijking";
  if (/validate|validation|report.*quality|verify/i.test(stage)) return "Eindcontrole van beeld en streams";
  if (/execute|ffmpeg.*command/i.test(stage)) return "Definitieve encode";
  if (/probe|analyse|analyze/i.test(stage)) return "Bronanalyse";
  if (/replace.*original|set.*original/i.test(stage)) return "Bestandsbesluit afronden";
  return stage;
}

export function workerTiming(worker: Pick<ProcessingActiveWorker, "eta" | "startedAt">, now = Date.now()): string {
  const elapsed = worker.startedAt ? now - Date.parse(worker.startedAt) : NaN;
  const age = Number.isFinite(elapsed) && elapsed >= 0 ? `${Math.max(1, Math.floor(elapsed / 60_000))} min bezig` : null;
  const eta = worker.eta?.trim();
  const knownEta = eta && !/calc|unknown|n\/a|nan|infinity|^-+$|^0+:0+(?::0+)?$/i.test(eta) ? `Resterend circa ${eta}` : null;
  return [age, knownEta].filter(Boolean).join(" · ") || "Nog geen betrouwbare tijdschatting";
}
