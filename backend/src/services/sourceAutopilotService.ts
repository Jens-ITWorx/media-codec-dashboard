import type { MediaSelector } from "../domain/mediaSelector";
import { DEFAULT_SEARCH_COOLDOWN_DAYS } from "../domain/sourceUpgrades";
import type { MediaRecord } from "../repositories/mediaRepository";
import type { createOperationsRepository, SourceAutopilotSettings } from "../repositories/operationsRepository";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";
import type { QualityReportStore } from "./qualityReportStore";

type OperationsRepository = ReturnType<typeof createOperationsRepository>;
const MAX_EVIDENCE_AGE_MS = 6 * 60 * 60_000;
/** A call that Sonarr or Radarr refused searched for nothing: its title waits a day, so that one bad title cannot use up every run. */
const FAILED_SEARCH_RETRY_DAYS = 1;

export type SourceAutopilotCandidate = {
  reportItemId: string;
  mediaId: number;
  title: string;
  collectionTitle: string;
  source: "sonarr" | "radarr";
  sourceTier: string;
  priority: number;
  reason: string;
};

export type SourceAutopilotState = {
  enabled: boolean;
  status: "disabled" | "idle" | "running" | "attention";
  intervalMs: number;
  candidateCount: number;
  eligibleCount: number;
  dailyUsed: number;
  lastRunAt: string | null;
  lastSearched: number;
  lastError: string | null;
  settings: SourceAutopilotSettings;
  preview: SourceAutopilotCandidate[];
};

export type SourceAutopilotService = {
  getState: () => SourceAutopilotState;
  run: () => Promise<SourceAutopilotState>;
  updateSettings: (settings: Omit<SourceAutopilotSettings, "updatedAt">) => SourceAutopilotState;
};

function daysAgo(iso: string, days: number): string {
  const date = new Date(iso);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString();
}

function utcDayStart(iso: string): string {
  const date = new Date(iso);
  date.setUTCHours(0, 0, 0, 0);
  return date.toISOString();
}

export function createSourceAutopilotService(deps: {
  intervalMs?: number;
  operationsRepository: OperationsRepository;
  qualityControlRepository: QualityControlRepository;
  reportStore: QualityReportStore;
  getMediaItems: (selector?: MediaSelector) => MediaRecord[];
  searchSourceMedia: (source: "sonarr" | "radarr", externalMediaId: string, instanceId: string) => Promise<{ commandId: number | null }>;
  now?: () => string;
}): SourceAutopilotService {
  const now = deps.now ?? (() => new Date().toISOString());
  const intervalMs = deps.intervalMs ?? 30 * 60_000;
  const defaults = { enabled: false, minimumPriority: 60, maxSearchesPerRun: 2, maxSearchesPerDay: 5, cooldownDays: DEFAULT_SEARCH_COOLDOWN_DAYS };
  let settings = deps.operationsRepository.getSourceAutopilotSettings(defaults);
  let running = false;
  let state: SourceAutopilotState = {
    enabled: settings.enabled,
    status: settings.enabled ? "idle" : "disabled",
    intervalMs,
    candidateCount: 0,
    eligibleCount: 0,
    dailyUsed: 0,
    lastRunAt: null,
    lastSearched: 0,
    lastError: null,
    settings,
    preview: [],
  };

  function buildPreview(): void {
    const timestamp = now();
    const snapshot = deps.reportStore.readSnapshot();
    if (!snapshot) {
      state = { ...state, candidateCount: 0, eligibleCount: 0, preview: [] };
      throw new Error("Bronautopilot wacht op een volledige kwaliteitsmeting.");
    }
    if (Date.parse(timestamp) - Date.parse(snapshot.generatedAt) > MAX_EVIDENCE_AGE_MS) {
      state = { ...state, candidateCount: 0, eligibleCount: 0, preview: [] };
      throw new Error("Bronautopilot weigert verouderd kwaliteitsbewijs; laat eerst de snelle audit afronden.");
    }
    const reportItems = snapshot.items.filter((item) =>
      item.decision.code === "replace-source" && item.redownloadPriority >= settings.minimumPriority,
    );
    const linked = deps.qualityControlRepository.getSourceAutopilotLinks(reportItems.map((item) => item.id));
    const linkedById = new Map(linked.map((item) => [item.reportItemId, item]));
    const mediaById = new Map(deps
      .getMediaItems({ ids: linked.flatMap((item) => item.mediaId == null ? [] : [item.mediaId]) })
      .map((item) => [item.id, item]));
    // Ends the searches that found a new source or are past the cooldown, so that they no longer hold their title.
    deps.operationsRepository.reconcileSourceUpgradeRequests(timestamp);
    const blocked = deps.operationsRepository.listSourceSearchBlocks({
      since: daysAgo(timestamp, settings.cooldownDays), failedSince: daysAgo(timestamp, FAILED_SEARCH_RETRY_DAYS),
    });
    const candidates = reportItems.flatMap((item): SourceAutopilotCandidate[] => {
      if (item.codec.toLocaleLowerCase() === "av1" && item.av1Health.status !== "probable-loss") return [];
      const qualityItem = linkedById.get(item.id);
      // A report is advice about one exact source generation.  Never search
      // from stale evidence or while that generation is already processing.
      if (!qualityItem || qualityItem.workflowState !== "source-review") return [];
      const media = qualityItem?.mediaId == null ? null : mediaById.get(qualityItem.mediaId);
      if (!media || !media.externalMediaId || (media.source !== "sonarr" && media.source !== "radarr")) return [];
      if (blocked.has(media.id)) return [];
      return [{
        reportItemId: item.id,
        mediaId: media.id,
        title: media.title,
        collectionTitle: item.collectionTitle,
        source: media.source,
        sourceTier: item.sourceTier,
        priority: item.redownloadPriority,
        reason: item.recommendation || item.reasons || "Bronrisico overschrijdt de ingestelde grens",
      }];
    });
    const dailyUsed = deps.operationsRepository.countSourceUpgradeRequestsSince(utcDayStart(timestamp));
    state = {
      ...state,
      enabled: settings.enabled,
      status: settings.enabled ? (state.status === "attention" ? "attention" : "idle") : "disabled",
      candidateCount: reportItems.length,
      eligibleCount: candidates.length,
      dailyUsed,
      settings,
      preview: candidates.slice(0, 10),
    };
  }

  async function run(): Promise<SourceAutopilotState> {
    settings = deps.operationsRepository.getSourceAutopilotSettings(defaults);
    if (!settings.enabled) {
      state = { ...state, enabled: false, status: "disabled", settings, candidateCount: 0, eligibleCount: 0, preview: [] };
      return { ...state };
    }
    if (running) return { ...state };
    running = true;
    state = { ...state, status: "running", lastSearched: 0, lastError: null };
    let searched = 0;
    const failures: string[] = [];

    try {
      buildPreview();
      const timestamp = now();
      const remainingToday = Math.max(0, settings.maxSearchesPerDay - state.dailyUsed);
      const limit = Math.min(settings.maxSearchesPerRun, remainingToday);
      const seenCollections = new Set<string>();
      const selected = state.preview.filter((candidate) => {
        const key = candidate.collectionTitle.toLocaleLowerCase();
        if (seenCollections.has(key)) return false;
        seenCollections.add(key);
        return true;
      }).slice(0, limit);
      const mediaById = new Map(deps
        .getMediaItems({ ids: selected.map((candidate) => candidate.mediaId) })
        .map((item) => [item.id, item]));
      for (const candidate of selected) {
        const media = mediaById.get(candidate.mediaId);
        if (!media) continue;
        const request = deps.operationsRepository.createSourceUpgradeRequest({
          mediaId: media.id,
          source: candidate.source,
          instanceId: media.instanceId,
          externalMediaId: media.externalMediaId,
          title: media.title,
          baselinePath: media.path,
          baselineSizeBytes: media.sizeBytes,
          baselineImportedAt: media.lastImportedAt,
          requestedAt: now(),
          detail: `Bronautopilot · risico ${candidate.priority}/100 · ${candidate.reason}`,
        });
        try {
          const command = await deps.searchSourceMedia(candidate.source, media.externalMediaId, media.instanceId);
          deps.operationsRepository.updateSourceUpgradeRequest(request.id, "searching", command.commandId == null ? "Bronautopilot: zoekopdracht aanvaard" : `Bronautopilot: Arr-opdracht ${command.commandId} gestart`);
          searched += 1;
        } catch (error) {
          const message = error instanceof Error ? error.message : "Bronzoekopdracht is mislukt";
          deps.operationsRepository.updateSourceUpgradeRequest(request.id, "failed", `Bronautopilot: ${message}`);
          failures.push(`${candidate.title}: ${message}`);
        }
      }
      deps.operationsRepository.addIntegrationAudit({
        integration: "source-autopilot",
        action: "search",
        itemCount: searched,
        status: failures.length > 0 ? "failed" : "submitted",
        createdAt: timestamp,
        detail: failures.length > 0 ? failures.slice(0, 3).join(" | ") : selected.length === 0 ? "Geen kandidaat binnen limieten en cooldown" : undefined,
      });
      buildPreview();
      state = { ...state, status: failures.length > 0 ? "attention" : "idle", lastRunAt: now(), lastSearched: searched, lastError: failures.length > 0 ? failures.slice(0, 3).join(" | ") : null };
      return { ...state };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Bronautopilot is mislukt";
      state = { ...state, status: "attention", lastRunAt: now(), lastSearched: searched, lastError: message };
      return { ...state };
    } finally {
      running = false;
    }
  }

  return {
    getState: () => ({ ...state }),
    run,
    updateSettings(nextSettings) {
      settings = deps.operationsRepository.saveSourceAutopilotSettings(nextSettings, now());
      state = {
        ...state,
        settings,
        enabled: settings.enabled,
        status: settings.enabled ? "idle" : "disabled",
        lastError: null,
        ...(!settings.enabled ? { candidateCount: 0, eligibleCount: 0, preview: [] } : {}),
      };
      return { ...state };
    },
  };
}
