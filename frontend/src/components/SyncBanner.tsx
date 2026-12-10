import type { DashboardSyncState } from "../lib/types";

type SyncBannerProps = {
  compact?: boolean;
  syncState?: DashboardSyncState | null;
  error: string | null;
  fetchedAt?: string | null;
  loading: boolean;
  warnings: string[];
};

function formatSyncLabel(status?: DashboardSyncState["status"], warningCount?: number): string {
  if (warningCount && status !== "error") return "Synchronisatie vraagt aandacht";
  switch (status) {
    case "running":
      return "Synchronisatie bezig";
    case "degraded":
      return "Synchronisatie vraagt aandacht";
    case "error":
      return "Synchronisatie geblokkeerd";
    case "idle":
      return "Realtime synchronisatie gezond";
    default:
      return warningCount ? "Synchronisatie vraagt aandacht" : "Momentopname laden";
  }
}

function formatNarrative(syncState?: DashboardSyncState | null, loading?: boolean): string {
  if (loading || syncState?.status === "running") {
    return "Het dashboard ververst de actuele mediastatus vanuit de bronapplicaties.";
  }

  if (syncState?.status === "idle") {
    return "De SQLite-cache en live bronpolling zijn afgestemd op de nieuwste bibliotheekstatus.";
  }

  if (syncState?.status === "degraded") {
    return "Een of meer bronnen vragen aandacht; de gecachete bibliotheek blijft beschikbaar voor controle.";
  }

  return "Controleer de bronnen voordat de cache opnieuw als betrouwbaar kan worden beschouwd.";
}

function formatCompactNarrative(syncState?: DashboardSyncState | null, loading?: boolean): string {
  if (loading || syncState?.status === "running") {
    return "De live bibliotheekcache wordt ververst.";
  }

  if (syncState?.status === "idle") {
    return "De SQLite-cache is afgestemd op de gevolgde bibliotheek.";
  }

  if (syncState?.status === "degraded") {
    return "De cache is beschikbaar, maar een of meer bronnen vragen aandacht.";
  }

  return "Broncontrole is nodig voordat de cache opnieuw betrouwbaar is.";
}

export function SyncBanner({ compact = false, syncState, error, fetchedAt, loading, warnings }: SyncBannerProps) {
  const cacheAvailable = Boolean(syncState?.lastSuccessfulUpdateAt ?? fetchedAt);
  const bannerTone =
    error || syncState?.status === "error"
      ? "sync-banner--error"
      : syncState?.status === "degraded" || warnings.length > 0
        ? "sync-banner--warning"
        : "sync-banner--ok";
  const headline = error ? (cacheAvailable ? "Bronnen vragen aandacht" : "Synchronisatie geblokkeerd") : formatSyncLabel(syncState?.status, warnings.length);
  const support =
    warnings[0] ??
    (error && cacheAvailable ? "De bibliotheekcache blijft beschikbaar terwijl de bronverbinding herstelt." : error) ??
    (compact ? formatCompactNarrative(syncState, loading) : formatNarrative(syncState, loading));

  return (
    <section className={`sync-banner ${bannerTone}${compact ? " sync-banner--compact" : ""}`} aria-label="Synchronisatiestatus">
      <div className="sync-banner__body">
        <div className="sync-banner__icon" aria-hidden="true">
          !
        </div>
        <div>
          <h2>{headline}</h2>
          <p className="sync-banner__meta">{support}</p>
        </div>
      </div>
      <div className="sync-banner__aside">
        <span>{syncState?.lastSuccessfulUpdateAt ?? fetchedAt ? "Cache ververst" : "Wachten op cache"}</span>
        <strong>{warnings.length > 0 ? `${warnings.length} waarschuwing${warnings.length === 1 ? "" : "en"}` : "Alleen-lezen cache"}</strong>
      </div>
    </section>
  );
}
