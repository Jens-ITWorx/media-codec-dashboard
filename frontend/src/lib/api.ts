import { appendLibraryRefinements, type LibraryRefinements } from "./libraryRefinements";
import { buildLibraryViews } from "./libraryViews";
import { apiFailureMessage, apiFetch, readApiError, readApiJson } from "./auth";
import type { CodecLabExperiment } from "./codecLab";
import type {
  Codec,
  ConversionInsights,
  DashboardFilters,
  DashboardItem,
  DashboardPayload,
  DashboardShellSnapshot,
  DashboardStatus,
  MediaWorkspacePayload,
  OverviewPayload,
  QualityReportFilters,
  QualityReportWorkspace,
  QualityControlWorkspace,
  QualityCorpusReport,
  QualityIntelligenceReport,
  QualityReportsModule,
  QualityPilotSelection,
  LedgerFilters,
  LedgerPayload,
  LibraryWallPayload,
  LiveOperations,
  TdarrWorkspace,
  StatisticsPayload,
  SeriesDetailPayload,
  SeriesWorkspacePayload,
} from "./types";

function requireOk(response: Response, message: string): void {
  if (!response.ok) throw new Error(apiFailureMessage(response, message));
}

export async function fetchLedger(
  query: LedgerFilters & { limit: number; offset: number },
  signal?: AbortSignal,
): Promise<LedgerPayload> {
  const params = new URLSearchParams();
  params.set("limit", String(query.limit));
  params.set("offset", String(query.offset));
  if (query.completedFrom) params.set("completedFrom", query.completedFrom);
  if (query.completedBefore) params.set("completedBefore", query.completedBefore);
  if (query.origin) params.set("origin", query.origin);
  if (query.outcome) params.set("outcome", query.outcome);
  if (query.sourceCodec) params.set("sourceCodec", query.sourceCodec);
  if (query.currentCodec) params.set("currentCodec", query.currentCodec);
  if (query.search) params.set("search", query.search);
  if (query.sort) params.set("sort", query.sort);
  if (query.direction) params.set("direction", query.direction);
  const response = await apiFetch(`/api/platform/ledger?${params.toString()}`, { signal });
  requireOk(response, "Het herkomstregister kon niet worden geladen");
  return readApiJson<LedgerPayload>(response, "Het herkomstregister kon niet worden geladen");
}

export async function fetchStatistics(signal?: AbortSignal): Promise<StatisticsPayload> {
  const response = await apiFetch("/api/platform/statistics", { signal });
  requireOk(response, "Inzichten konden niet worden geladen");
  return readApiJson<StatisticsPayload>(response, "Inzichten konden niet worden geladen");
}

export type RemuxAdviceItem = {
  torrent: string;
  release: string | null;
  file: string | null;
  status: "replace" | "better-but-larger" | "keep" | "differs" | "higher-resolution" | "adds-hdr" | "not-comparable" | "unmatched" | "incomplete" | "queued" | "failed" | "unreadable";
  detail?: string | null;
  sourceKind?: "remux" | "bluray" | "web" | "hdtv" | "unknown";
  downloadBytes?: number | null;
  downloadCodec?: string | null;
  downloadHdr?: string | null;
  downloadBitrate?: number | null;
  downloadResolution?: string | null;
  downloadVmaf?: number | null;
  libraryCodec?: string | null;
  libraryHdr?: string | null;
  libraryBitrate?: number | null;
  libraryResolution?: string | null;
  mediaId?: number;
  title?: string;
  secondaryTitle?: string | null;
  libraryPath?: string;
  libraryBytes?: number | null;
  libraryVmaf?: number | null;
  av1Vmaf?: number | null;
  av1Crf?: number | null;
  av1PredictedBytes?: number | null;
  /** Audio and subtitles the conversion copies unchanged from the remux; part of av1PredictedBytes. */
  av1CopiedBytes?: number | null;
  /** Download time minus library time for the same picture, when a different intro or logo shifted them. */
  offsetSeconds?: number | null;
  measuredAt?: string | null;
};
export type RemuxAdvicePayload =
  | { available: false; reason: "missing" | "invalid" }
  | { available: true; label: string; generatedAt: string; targetVmaf: number; items: RemuxAdviceItem[] };

export async function fetchRemuxAdvice(signal?: AbortSignal): Promise<RemuxAdvicePayload> {
  const response = await apiFetch("/api/platform/remux-advice", { signal });
  requireOk(response, "Het remux-advies kon niet worden geladen");
  return readApiJson<RemuxAdvicePayload>(response, "Het remux-advies kon niet worden geladen");
}

export type ReleaseHdrFormat = "DV" | "HDR10+" | "HDR10" | "HLG";
/** What a release name and NFO state; null = not stated. Mirrors backend/src/domain/releaseNfo.ts. */
export type ReleaseFacts = {
  name: string;
  source: "remux" | "uhd-bluray" | "bluray" | "web" | "hdtv" | "dvd" | "unknown";
  codec: string | null;
  width: number | null;
  height: number | null;
  resolutionClass: number | null;
  fps: number | null;
  videoBitrateBps: number | null;
  totalBitrateBps: number | null;
  sourceBitrateBps: number | null;
  crf: number | null;
  sizeBytes: number | null;
  durationSeconds: number | null;
  perEpisode: boolean;
  hdr: ReleaseHdrFormat[];
  hdrStated: boolean;
  dvProfile: number | null;
  edition: string | null;
  aiMarkers: string[];
  audio: { codecs: string[]; atmos: boolean; channels: number | null };
  subtitles: { stated: boolean; dutch: boolean };
  gpuEncoded: boolean;
};
export type ReleaseLibraryFacts = {
  label: string;
  codec: string | null;
  resolutionClass: number | null;
  hdr: ReleaseHdrFormat[];
  hdrKnown: boolean;
  videoBitrateBps: number | null;
  totalBitrateBps: number | null;
  sizeBytes: number | null;
  durationSeconds: number | null;
  sourceTier: string | null;
  episodes: number | null;
  dvOnly: boolean;
  fps: number | null;
  edition: string | null;
  /** atmos null: your file name does not say. */
  audio: { codecs: string[]; channels: number | null; atmos: boolean | null } | null;
  audit: { priority: string; reason: string | null; replace: "required" | "optional" | null } | null;
  preserved: { code: string; label: string } | null;
  /** The platform's conversion that is the file on disk now; gpu null when the encoder was not recorded. */
  transcode: {
    encoder: string | null; gpu: boolean | null; sourceCodec: string | null; sourceSizeBytes: number | null;
    metric: { name: "VMAF" | "XPSNR"; score: number; passed: boolean } | null; share: string | null;
    sourceWeight: number | null;
  } | null;
  /** The audit's verdict on an AV1 file against comparable files in the library. */
  av1Health: { status: "probable-loss" | "inspect"; reason: string | null; share: string | null } | null;
  /** A season's codec weight per episode (GPU encodes included); null for a single file. */
  efficiency: { video: number | null; total: number | null; gpu: boolean } | null;
};
export type ReleaseEstimateResult = {
  release: ReleaseFacts;
  match: { status: "matched" | "ambiguous" | "not-found" | "unparsed"; candidates: Array<{ key: string; label: string }>; selected: string | null; note: string | null };
  library: ReleaseLibraryFacts | null;
  verdict: { kind: "promising" | "doubtful" | "not-better"; reasons: string[] } | null;
};

/** An estimate from a pasted release name and NFO. Nothing is downloaded or stored. */
export async function estimateRelease(input: { releaseName: string; nfo: string; sizeBytes?: number; target?: string }, signal?: AbortSignal): Promise<ReleaseEstimateResult> {
  const response = await apiFetch("/api/platform/release-estimate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  requireOk(response, "De inschatting kon niet worden gemaakt");
  return readApiJson<ReleaseEstimateResult>(response, "De inschatting kon niet worden gemaakt");
}

export async function fetchLibraryWall(signal?: AbortSignal): Promise<LibraryWallPayload> {
  const response = await apiFetch("/api/platform/library/wall", { signal });
  requireOk(response, "De wand kon niet worden opgemeten");
  return readApiJson<LibraryWallPayload>(response, "De wand kon niet worden opgemeten");
}

export async function fetchCodecLabExperiments(offset: number, signal?: AbortSignal): Promise<{ experiments: CodecLabExperiment[]; nextOffset?: number }> {
  const message = "Codec Lab-experimenten konden niet worden geladen";
  const response = await apiFetch(`/api/codec-lab/experiments${offset > 0 ? `?offset=${offset}` : ""}`, { signal });
  requireOk(response, message);
  const payload = await readApiJson<{ experiments?: CodecLabExperiment[]; nextOffset?: number } | null>(response, message);
  if (!Array.isArray(payload?.experiments)) {
    throw new Error("Codec Lab gaf een onvolledig antwoord");
  }
  const { experiments, nextOffset } = payload;
  return {
    experiments,
    nextOffset: nextOffset !== undefined && Number.isSafeInteger(nextOffset) && nextOffset > offset ? nextOffset : undefined,
  };
}

export async function fetchQualityIntelligence(itemKey: string, signal?: AbortSignal): Promise<QualityIntelligenceReport> {
  const response = await apiFetch(`/api/platform/quality-intelligence/items/${itemKey}`, { signal });
  requireOk(response, "Het Ollama-dossier kon niet worden geladen");
  return readApiJson<QualityIntelligenceReport>(response, "Het Ollama-dossier kon niet worden geladen");
}

export async function analyzeQualityItem(itemKey: string): Promise<QualityIntelligenceReport> {
  const response = await apiFetch(`/api/platform/quality-intelligence/items/${itemKey}/analyze`, { method: "POST" });
  requireOk(response, "De Ollama-analyse kon niet worden uitgevoerd");
  return readApiJson<QualityIntelligenceReport>(response, "De Ollama-analyse kon niet worden uitgevoerd");
}

export async function saveQualityFeedback(itemKey: string, input: {
  decision: "transcode" | "keep" | "reacquire" | "defer";
  rating: "useful" | "needs-adjustment";
  note?: string;
}): Promise<QualityIntelligenceReport> {
  const response = await apiFetch(`/api/platform/quality-intelligence/items/${itemKey}/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  requireOk(response, "De feedback kon niet worden opgeslagen");
  return readApiJson<QualityIntelligenceReport>(response, "De feedback kon niet worden opgeslagen");
}

export async function fetchQualityCorpus(signal?: AbortSignal): Promise<QualityCorpusReport> {
  const response = await apiFetch("/api/platform/quality-intelligence/corpus", { signal });
  requireOk(response, "De kwaliteitsdataset kon niet worden geladen");
  return readApiJson<QualityCorpusReport>(response, "De kwaliteitsdataset kon niet worden geladen");
}

export async function analyzeQualityCorpus(): Promise<QualityCorpusReport> {
  const response = await apiFetch("/api/platform/quality-intelligence/corpus/analyze", { method: "POST" });
  requireOk(response, "De analyse van de kwaliteitsdataset kon niet worden uitgevoerd");
  return readApiJson<QualityCorpusReport>(response, "De analyse van de kwaliteitsdataset kon niet worden uitgevoerd");
}

export async function fetchQualityControl(signal?: AbortSignal): Promise<QualityControlWorkspace> {
  const response = await apiFetch("/api/platform/quality-control", { signal });
  requireOk(response, "De kwaliteitscontrole kon niet worden geladen");
  const payload = await readApiJson<Partial<QualityControlWorkspace>>(response, "De kwaliteitscontrole kon niet worden geladen");
  if (!payload.summary?.states || !Array.isArray(payload.review) || !Array.isArray(payload.ready) || !Array.isArray(payload.processing)) {
    throw new Error("De kwaliteitscontrole gaf een onvolledig antwoord");
  }
  return payload as QualityControlWorkspace;
}

export async function fetchQualityReports(signal?: AbortSignal): Promise<QualityReportsModule> {
  const response = await apiFetch("/api/platform/quality-intelligence/reports", { signal });
  requireOk(response, "Ollama-rapporten konden niet worden geladen");
  return readApiJson<QualityReportsModule>(response, "Ollama-rapporten konden niet worden geladen");
}

export async function reviewQualityRecommendation(
  recommendationKey: string,
  input: { decision: "accepted" | "rejected" | "pending"; note?: string },
): Promise<QualityReportsModule> {
  const response = await apiFetch(`/api/platform/quality-intelligence/recommendations/${recommendationKey}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new Error(await readApiError(response, "Aanbeveling kon niet worden bijgewerkt"));
  }
  return readApiJson<QualityReportsModule>(response, "De bijgewerkte aanbeveling kon niet worden gelezen");
}

export async function fetchQualitySelection(reportItemIds: string[], signal?: AbortSignal): Promise<QualityPilotSelection> {
  const params = new URLSearchParams();
  reportItemIds.slice(0, 10).forEach((id) => params.append("reportItemId", id));
  const response = await apiFetch(`/api/platform/quality-control/selection?${params}`, { signal });
  requireOk(response, "De kwaliteitsselectie kon niet worden gekoppeld");
  return readApiJson<QualityPilotSelection>(response, "De kwaliteitsselectie kon niet worden gekoppeld");
}

export async function fetchLiveActivity(signal?: AbortSignal): Promise<Pick<LiveOperations, "generatedAt" | "audit">> {
  const response = await apiFetch("/api/platform/activity", { signal });
  requireOk(response, "De live activiteit kon niet worden geladen");
  const payload = await readApiJson<Partial<Pick<LiveOperations, "generatedAt" | "audit">>>(response, "De live activiteit kon niet worden geladen");
  if (!payload.audit || typeof payload.audit.status !== "string" || typeof payload.audit.percent !== "number") {
    throw new Error("De live activiteit gaf een onvolledig antwoord");
  }
  return payload as Pick<LiveOperations, "generatedAt" | "audit">;
}

export async function fetchTdarrWorkspace(signal?: AbortSignal): Promise<TdarrWorkspace> {
  const response = await apiFetch("/api/operations/tdarr", { signal });
  requireOk(response, "De Tdarr-status kon niet worden geladen");
  return readApiJson<TdarrWorkspace>(response, "De Tdarr-status kon niet worden geladen");
}

export async function updateTdarrAutomation(settings: NonNullable<NonNullable<TdarrWorkspace["automation"]>["settings"]>): Promise<NonNullable<TdarrWorkspace["automation"]>> {
  const { updatedAt: _updatedAt, ...payload } = settings;
  const response = await apiFetch("/api/operations/tdarr/automation", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  requireOk(response, "Automatische verwerking kon niet worden bijgewerkt");
  return readApiJson<NonNullable<TdarrWorkspace["automation"]>>(response, "Automatische verwerking kon niet worden bijgewerkt");
}

export async function updateSourceAutopilot(settings: NonNullable<NonNullable<TdarrWorkspace["sourceAutopilot"]>["settings"]>): Promise<NonNullable<TdarrWorkspace["sourceAutopilot"]>> {
  const { updatedAt: _updatedAt, ...payload } = settings;
  const response = await apiFetch("/api/operations/source-autopilot", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  requireOk(response, "Bronautopilot kon niet worden bijgewerkt");
  return readApiJson<NonNullable<TdarrWorkspace["sourceAutopilot"]>>(response, "Bronautopilot kon niet worden bijgewerkt");
}

function createEmptyConversionInsights(): ConversionInsights {
  return {
    av1SizeBytes: 0,
    h264BacklogSizeBytes: 0,
    h265BacklogSizeBytes: 0,
    nonAv1SizeBytes: 0,
    prioritySizeBytes: 0,
    topCandidate: null,
    totalSizeBytes: 0,
    unknownSizeBytes: 0,
  };
}

export async function fetchQualityReport(options: {
  filters: QualityReportFilters;
  collectionLimit?: number;
  limit?: number;
  offset?: number;
  selectedId?: string | null;
  signal?: AbortSignal;
}): Promise<QualityReportWorkspace> {
  const params = new URLSearchParams();
  const { filters } = options;
  if (options.collectionLimit != null) params.set("collectionLimit", String(options.collectionLimit));
  if (filters.search.trim()) params.set("search", filters.search.trim());
  if (filters.codec !== "all") params.set("codec", filters.codec);
  if (filters.collection) params.set("collection", filters.collection);
  if (filters.hdr !== "all") params.set("hdr", filters.hdr);
  if (filters.deep !== "all") params.set("deep", filters.deep);
  if (filters.minPriority > 0) params.set("minPriority", String(filters.minPriority));
  if (filters.mediaKind !== "all") params.set("mediaKind", filters.mediaKind);
  if (filters.sort !== "priority") params.set("sort", filters.sort);
  if (filters.direction !== "desc") params.set("direction", filters.direction);
  if (filters.workflow !== "all") params.set("workflow", filters.workflow);
  if (filters.decision !== "all") params.set("decision", filters.decision);
  if (filters.playback && filters.playback !== "all") params.set("playback", filters.playback);
  if (filters.sourceReason && filters.sourceReason !== "all") params.set("sourceReason", filters.sourceReason);
  if (filters.av1Health !== "all") params.set("av1Health", filters.av1Health);
  if (filters.evidence !== "all") params.set("evidence", filters.evidence);
  if (options.limit != null) params.set("limit", String(options.limit));
  if (options.offset != null && options.offset > 0) params.set("offset", String(options.offset));
  if (options.selectedId) params.set("selectedId", options.selectedId);
  const query = params.toString();
  const response = await apiFetch(query ? `/api/platform/quality?${query}` : "/api/platform/quality", {
    signal: options.signal,
  });
  requireOk(response, "De kwaliteitscontrole kon niet worden geladen");
  return readApiJson<QualityReportWorkspace>(response, "De kwaliteitscontrole kon niet worden geladen");
}

export function createQualityExportUrl(filters: QualityReportFilters): string {
  const params = new URLSearchParams();
  if (filters.search.trim()) params.set("search", filters.search.trim());
  if (filters.codec !== "all") params.set("codec", filters.codec);
  if (filters.collection) params.set("collection", filters.collection);
  if (filters.hdr !== "all") params.set("hdr", filters.hdr);
  if (filters.deep !== "all") params.set("deep", filters.deep);
  if (filters.minPriority > 0) params.set("minPriority", String(filters.minPriority));
  if (filters.mediaKind !== "all") params.set("mediaKind", filters.mediaKind);
  if (filters.sort !== "priority") params.set("sort", filters.sort);
  if (filters.direction !== "desc") params.set("direction", filters.direction);
  if (filters.playback && filters.playback !== "all") params.set("playback", filters.playback);
  if (filters.sourceReason && filters.sourceReason !== "all") params.set("sourceReason", filters.sourceReason);
  if (filters.av1Health !== "all") params.set("av1Health", filters.av1Health);
  if (filters.evidence !== "all") params.set("evidence", filters.evidence);
  if (filters.workflow !== "all") params.set("workflow", filters.workflow);
  if (filters.decision !== "all") params.set("decision", filters.decision);
  const query = params.toString();
  return query ? `/api/platform/quality/export.csv?${query}` : "/api/platform/quality/export.csv";
}

function createConversionInsightsFromItems(items: DashboardItem[]): ConversionInsights {
  const insights = items.reduce<ConversionInsights>((accumulator, item) => {
    const sizeBytes = item.sizeBytes ?? 0;

    accumulator.totalSizeBytes += sizeBytes;

    if (item.status === "av1") {
      accumulator.av1SizeBytes += sizeBytes;
    } else {
      accumulator.prioritySizeBytes += sizeBytes;

      if (item.codecNormalized === "h265") {
        accumulator.h265BacklogSizeBytes += sizeBytes;
      }

      if (item.codecNormalized === "h264") {
        accumulator.h264BacklogSizeBytes += sizeBytes;
      }
    }

    if (item.status === "non-av1") {
      accumulator.nonAv1SizeBytes += sizeBytes;
    }

    if (item.status === "unknown") {
      accumulator.unknownSizeBytes += sizeBytes;
    }

    return accumulator;
  }, createEmptyConversionInsights());
  const topCandidate = items.find((item) => item.status !== "av1") ?? null;

  return {
    ...insights,
    topCandidate,
  };
}

function toShellSnapshot(payload: DashboardPayload): DashboardShellSnapshot {
  const views = buildLibraryViews(payload);

  return {
    fetchedAt: payload.fetchedAt,
    conversionInsights: payload.conversionInsights ?? createConversionInsightsFromItems(payload.items),
    libraryCounts: {
      films: views.overview.filmCount,
      priorities: views.overview.priorityCount,
      series: views.overview.seriesCount,
    },
    sourceCounts: payload.items.reduce(
      (counts, item) => {
        counts[item.source] += 1;
        return counts;
      },
      { radarr: 0, sonarr: 0 },
    ),
    summary: payload.summary,
    syncState: payload.syncState,
    operations: payload.operations,
    recentImports: payload.recentImports ?? payload.items
      .filter((item) => item.lastImportedAt !== null)
      .sort((left, right) => (right.lastImportedAt ?? "").localeCompare(left.lastImportedAt ?? ""))
      .slice(0, 8),
    savedViews: payload.savedViews ?? [],
    warnings: payload.warnings,
  };
}

function toOverviewPayload(payload: DashboardPayload): OverviewPayload {
  const shell = toShellSnapshot(payload);
  const views = buildLibraryViews(payload);
  const priorityPreview = views.priorities.slice(0, 8);
  const selectedItem = priorityPreview[0] ?? null;

  return {
    ...shell,
    totalCount: payload.items.length,
    visibleCount: payload.items.length,
    priorityPreviewTotalCount: views.overview.priorityCount,
    priorityPreviewVisibleCount: views.overview.priorityCount,
    activeItemId: selectedItem?.id ?? null,
    priorityPreview,
    selectedItem,
  };
}


export async function fetchOverview(options: {
  filters: DashboardFilters;
  limit?: number;
  selectedId?: number | null;
  signal?: AbortSignal;
}): Promise<OverviewPayload> {
  const searchParams = new URLSearchParams();

  appendOptionalMediaFilters(searchParams, options.filters);

  if (options.limit != null) {
    searchParams.set("limit", String(options.limit));
  }

  if (options.selectedId != null) {
    searchParams.set("selectedId", String(options.selectedId));
  }

  const query = searchParams.toString();
  const response = await apiFetch(query.length > 0 ? `/api/platform/overview?${query}` : "/api/platform/overview", {
    signal: options.signal,
  });

  requireOk(response, "Het overzicht kon niet worden geladen");

  const payload = await readApiJson<OverviewPayload | DashboardPayload>(response, "Het overzicht kon niet worden geladen");

  if ("priorityPreview" in payload) {
    return payload;
  }

  return toOverviewPayload(payload);
}

export async function fetchSettingsShell(options: { signal?: AbortSignal } = {}): Promise<DashboardShellSnapshot> {
  const response = await apiFetch("/api/platform/settings", { signal: options.signal });

  requireOk(response, "De platforminstellingen konden niet worden geladen");

  const payload = await readApiJson<DashboardShellSnapshot | DashboardPayload>(response, "De platforminstellingen konden niet worden geladen");

  if ("libraryCounts" in payload) {
    return payload;
  }

  return toShellSnapshot(payload);
}

export async function fetchSeriesWorkspace(options: LibraryRefinements & {
  codec: Codec | "all";
  includeItems?: boolean;
  limit?: number;
  offset?: number;
  search: string;
  selectedId: string | null;
  signal?: AbortSignal;
  status: DashboardStatus | "all";
  sort: DashboardFilters["sort"];
  direction: DashboardFilters["direction"];
}): Promise<SeriesWorkspacePayload> {
  const searchParams = new URLSearchParams();

  appendOptionalSeriesFilters(searchParams, options);
  appendLibraryRefinements(searchParams, options);
  if (options.sort !== "default") searchParams.set("sort", options.sort);
  if (options.direction !== "asc") searchParams.set("direction", options.direction);

  if (options.selectedId) {
    searchParams.set("selectedId", options.selectedId);
  }

  if (options.includeItems === false) {
    searchParams.set("includeItems", "false");
  }

  if (options.limit != null) {
    searchParams.set("limit", String(options.limit));
  }

  if (options.offset != null && options.offset > 0) {
    searchParams.set("offset", String(options.offset));
  }

  const query = searchParams.toString();
  const response = await apiFetch(query.length > 0 ? `/api/platform/series?${query}` : "/api/platform/series", {
    signal: options.signal,
  });

  requireOk(response, "De seriebibliotheek kon niet worden geladen");

  return readApiJson<SeriesWorkspacePayload>(response, "De seriebibliotheek kon niet worden geladen");
}

export async function fetchSeriesDetail(options: LibraryRefinements & {
  codec: Codec | "all";
  search: string;
  selectedId: string | null;
  signal?: AbortSignal;
  status: DashboardStatus | "all";
  sort: DashboardFilters["sort"];
  direction: DashboardFilters["direction"];
}): Promise<SeriesDetailPayload> {
  const searchParams = new URLSearchParams();

  appendOptionalSeriesFilters(searchParams, options);
  appendLibraryRefinements(searchParams, options);
  if (options.sort !== "default") searchParams.set("sort", options.sort);
  if (options.direction !== "asc") searchParams.set("direction", options.direction);

  if (options.selectedId) {
    searchParams.set("selectedId", options.selectedId);
  }

  const query = searchParams.toString();
  const response = await apiFetch(
    query.length > 0 ? `/api/platform/series/detail?${query}` : "/api/platform/series/detail",
    { signal: options.signal },
  );

  requireOk(response, "De seriedetails konden niet worden geladen");

  return readApiJson<SeriesDetailPayload>(response, "De seriedetails konden niet worden geladen");
}

function appendOptionalSeriesFilters(
  searchParams: URLSearchParams,
  options: LibraryRefinements & {
    codec: Codec | "all";
    search: string;
    status: DashboardStatus | "all";
  },
) {
  if (options.search.trim().length > 0) {
    searchParams.set("search", options.search.trim());
  }

  if (options.status !== "all") {
    searchParams.set("status", options.status);
  }

  if (options.codec !== "all") {
    searchParams.set("codec", options.codec);
  }
}

function appendOptionalMediaFilters(searchParams: URLSearchParams, filters: DashboardFilters) {
  appendLibraryRefinements(searchParams, filters);
  if (filters.search.trim().length > 0) {
    searchParams.set("search", filters.search.trim());
  }

  if (filters.status !== "all") {
    searchParams.set("status", filters.status);
  }

  if (filters.codec !== "all") {
    searchParams.set("codec", filters.codec);
  }

  if (filters.source !== "all") {
    searchParams.set("source", filters.source);
  }

  if (filters.mediaType !== "all") {
    searchParams.set("mediaType", filters.mediaType);
  }

  if (filters.minSizeBytes !== null) {
    searchParams.set("minSizeBytes", String(filters.minSizeBytes));
  }
  if (filters.sort !== "default") searchParams.set("sort", filters.sort);
  if (filters.direction !== "asc") searchParams.set("direction", filters.direction);
}

export function createMediaExportUrl(workspace: "films" | "priorities", filters: DashboardFilters): string {
  const searchParams = new URLSearchParams();

  appendOptionalMediaFilters(searchParams, filters);

  const query = searchParams.toString();
  const path = `/api/platform/${workspace}/export.csv`;

  return query.length > 0 ? `${path}?${query}` : path;
}

export async function fetchMediaWorkspace(options: {
  filters: DashboardFilters;
  limit?: number;
  offset?: number;
  selectedId: number | null;
  signal?: AbortSignal;
  workspace: "films" | "priorities";
}): Promise<MediaWorkspacePayload> {
  const searchParams = new URLSearchParams();

  appendOptionalMediaFilters(searchParams, options.filters);

  if (options.limit != null) {
    searchParams.set("limit", String(options.limit));
  }

  if (options.offset != null && options.offset > 0) {
    searchParams.set("offset", String(options.offset));
  }

  if (options.selectedId != null) {
    searchParams.set("selectedId", String(options.selectedId));
  }

  const query = searchParams.toString();
  const path = `/api/platform/${options.workspace}`;
  const response = await apiFetch(query.length > 0 ? `${path}?${query}` : path, { signal: options.signal });

  requireOk(response, "De mediabibliotheek kon niet worden geladen");

  return readApiJson<MediaWorkspacePayload>(response, "De mediabibliotheek kon niet worden geladen");
}
