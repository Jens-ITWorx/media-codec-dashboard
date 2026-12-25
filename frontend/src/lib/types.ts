import type { ImportPipelineEvidence } from "./importPipeline";
export type DashboardStatus = "av1" | "non-av1" | "unknown";
export type MediaSource = "radarr" | "sonarr";
export type MediaType = "episode" | "movie";
export type SyncStatus = "degraded" | "error" | "idle" | "running";
export type Codec = "av1" | "h264" | "h265" | "other" | "unknown";
export type PriorityBand = "low" | "medium" | "high" | "critical";
export type DashboardRoute = "overview" | "library" | "statistics" | "series" | "films" | "priorities" | "quality" | "processing" | "settings" | "ledger" | "codecLab";

export type LedgerOrigin = "converted" | "native-av1" | "not-converted";
export type LedgerOutcome = "converted" | "retained" | "failed" | "processing" | "not-submitted";

export type LedgerItem = {
  mediaId: number;
  title: string;
  secondaryTitle: string | null;
  path: string;
  currentCodec: string;
  sizeBytes: number | null;
  posterUrl?: string | null;
  origin: LedgerOrigin;
  outcome: LedgerOutcome;
  sourceCodec: string | null;
  outputCodec: string | null;
  sourceSizeBytes: number | null;
  outputSizeBytes: number | null;
  savingPercent: number | null;
  completedAt: string | null;
  reason: string;
};

export type LedgerFilters = {
  view?: "attempts";
  attemptOutcome?: "completed" | "retained" | "failed" | "processing" | "queued";
  failureCode?: string;
  sort?: "completed" | "title" | "size" | "saving" | "saving-percent";
  direction?: "asc" | "desc";
  completedFrom?: string;
  completedBefore?: string;
  origin?: LedgerOrigin;
  outcome?: LedgerOutcome;
  sourceCodec?: string;
  currentCodec?: string;
  search?: string;
};

export type LedgerPayload = {
  summary?: { verifiedConversions: number; savedBytes: number; sourceBytes: number; savingPercent: number | null };
  items: LedgerItem[];
  page: { limit: number; offset: number; returned: number; total: number; hasMore: boolean };
};
export type WebhookStatus = "failed" | "pending" | "processed";
export type WebhookEventKind = "natural" | "test";

export type DashboardItem = {
  importPipeline?: ImportPipelineEvidence;
  qualityEvidence?: {
    reportItemId: string | null;
    source: {
      codec: string | null;
      hdr: string | null;
      resolution: string | null;
      tier: string | null;
      confidence: string | null;
      sizeBytes: number | null;
      importedAt: string | null;
    };
    decision: {
      label: string | null;
      reason: string | null;
      evidenceLevel: string | null;
    };
    playbackStatus: string | null;
    attempt: {
      id: string;
      current: boolean | null;
      state: string;
      terminalOutcome: string | null;
      completedAt: string | null;
      comparisonCount: number;
      comparisonFailures: number;
      streamValidationPassed: boolean | null;
    } | null;
  };
  id: number;
  source: MediaSource;
  instanceId?: string;
  mediaType: MediaType;
  title: string;
  secondaryTitle?: string | null;
  codecRaw?: string | null;
  codecNormalized?: Codec;
  status: DashboardStatus;
  resolution?: string | null;
  sizeBytes?: number | null;
  path?: string;
  qualityProfile?: string | null;
  priorityBand?: PriorityBand;
  priorityReasons?: string[];
  priorityScore?: number;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  externalMediaId?: string;
  seriesExternalId?: string | null;
  updatedAt?: string;
  lastImportedAt?: string | null;
  lifecycle?: {
    detail: string;
    label: string;
    reportItemId: string | null;
    stage: "action-needed" | "audit-pending" | "native-av1" | "preserved" | "processing" | "queued" | "ready" | "verification-pending" | "verified";
  };
};

export type DashboardSummary = {
  total: number;
  av1: number;
  nonAv1: number;
  unknown: number;
};

export type DashboardSyncState = {
  status: SyncStatus;
  lastFullSyncAt: string | null;
  lastSuccessfulUpdateAt?: string | null;
  lastError: string | null;
};

export type DashboardWebhookEvent = {
  eventKind?: WebhookEventKind;
  id: number;
  source: MediaSource;
  eventType: string;
  externalId: string;
  mediaTitle?: string | null;
  mediaPath?: string | null;
  receivedAt: string;
  processedAt: string | null;
  processingDurationMs: number | null;
  status: WebhookStatus;
};

export type DashboardSourceOperations = {
  trackedFiles: number;
  webhookTotal: number;
  webhookPending: number;
  webhookProcessed: number;
  webhookFailed: number;
  latestNaturalWebhookAt?: string | null;
  latestNaturalWebhookEventType?: string | null;
  latestNaturalWebhookStatus?: WebhookStatus | null;
  naturalWebhookProcessed?: number;
  testWebhookProcessed?: number;
  latestWebhookAt: string | null;
  latestWebhookEventType: string | null;
  latestWebhookStatus: WebhookStatus | null;
};

export type DashboardOperations = {
  runtime: {
    frontendPollMs: number;
    fullResyncIntervalMs: number;
    webhookPaths: {
      radarr: string;
      sonarr: string;
    };
  };
  sources: Record<MediaSource, DashboardSourceOperations>;
  webhooks: {
    total: number;
    pending: number;
    processed: number;
    failed: number;
    natural?: number;
    test?: number;
    recent: DashboardWebhookEvent[];
  };
};

export type SavedWorkflowView = {
  count: number;
  description: string;
  filters: Partial<Pick<DashboardFilters, "codec" | "mediaType" | "minSizeBytes" | "source" | "status">>;
  id: "h265-backlog" | "large-h265" | "movies-to-convert" | "unknown-codecs";
  label: string;
  route: Extract<DashboardRoute, "films" | "priorities">;
  tone: DashboardStatus;
};

export type DashboardPayload = {
  summary: DashboardSummary;
  items: DashboardItem[];
  conversionInsights?: ConversionInsights;
  fetchedAt: string | null;
  syncState: DashboardSyncState;
  operations: DashboardOperations;
  recentImports?: DashboardItem[];
  savedViews?: SavedWorkflowView[];
  warnings: string[];
};

export type ConversionInsights = {
  av1SizeBytes: number;
  h264BacklogSizeBytes: number;
  h265BacklogSizeBytes: number;
  nonAv1SizeBytes: number;
  prioritySizeBytes: number;
  topCandidate: DashboardItem | null;
  totalSizeBytes: number;
  unknownSizeBytes: number;
};

export type DashboardShellSnapshot = {
  fetchedAt: string | null;
  conversionInsights: ConversionInsights;
  libraryCounts: {
    films: number;
    priorities: number;
    series: number;
  };
  sourceCounts: {
    radarr: number;
    sonarr: number;
  };
  summary: DashboardSummary;
  syncState: DashboardSyncState;
  operations: DashboardOperations;
  recentImports?: DashboardItem[];
  savedViews: SavedWorkflowView[];
  warnings: string[];
};

export type PageMeta = {
  hasMore: boolean;
  limit: number;
  offset: number;
  returned: number;
  total: number;
};

export type DashboardFilters = import("./libraryRefinements").LibraryRefinements & {
  codec: Codec | "all";
  search: string;
  status: DashboardStatus | "all";
  source: MediaSource | "all";
  mediaType: MediaType | "all";
  minSizeBytes: number | null;
  sort: "default" | "title" | "size" | "updated" | "codec" | "priority";
  direction: "asc" | "desc";
};

export type SeriesLibraryItem = {
  id: string;
  av1Count: number;
  backlogCount: number;
  episodeCount: number;
  items: DashboardItem[];
  latestImportedAt: string | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  status: DashboardStatus;
  title: string;
  unknownCount: number;
};

export type SeriesLibrarySummary = Omit<SeriesLibraryItem, "items">;

export type LibraryViews = {
  films: DashboardItem[];
  overview: {
    filmCount: number;
    priorityCount: number;
    seriesCount: number;
  };
  priorities: DashboardItem[];
  series: SeriesLibraryItem[];
};

export type SeriesWorkspacePayload = {
  shell: DashboardShellSnapshot;
  totalCount: number;
  visibleCount: number;
  activeSeriesId: string | null;
  page: PageMeta;
  series: SeriesLibrarySummary[];
  selectedSeries: SeriesLibraryItem | SeriesLibrarySummary | null;
};

export type SeriesDetailPayload = {
  activeSeriesId: string | null;
  selectedSeries: SeriesLibraryItem | null;
};

export type OverviewPayload = DashboardShellSnapshot & {
  totalCount: number;
  visibleCount: number;
  priorityPreviewTotalCount: number;
  priorityPreviewVisibleCount: number;
  activeItemId: number | null;
  priorityPreview: DashboardItem[];
  selectedItem: DashboardItem | null;
};

export type MediaWorkspacePayload = {
  shell: DashboardShellSnapshot;
  totalCount: number;
  visibleCount: number;
  activeItemId: number | null;
  page?: PageMeta;
  items: DashboardItem[];
  selectedItem: DashboardItem | null;
};

export type QualityWorkflowLane = "replace" | "convert" | "review" | "keep";
export type QualityCollectionKind = "series-season" | "series" | "movie" | "folder";
export type MediaDecisionCode = "replace-source" | "source-upgrade-optional" | "ready-for-av1" | "processing" | "retained" | "av1-verified" | "verification-pending" | "manual-review" | "av1-present";
export type MediaDecisionTone = "danger" | "warning" | "ready" | "active" | "calm" | "verified" | "review";
export type MediaDecision = { code: MediaDecisionCode; label: string; summary: string; nextAction: string; tone: MediaDecisionTone };
export type SourceDispositionCode = "accepted" | "upgrade-optional" | "replace-required" | "invalid";
export type CodecDispositionCode = "already-av1" | "ready-for-av1" | "processing" | "verification-pending" | "verified" | "preserved" | "blocked";
export type PreservationReasonCode = "quality-size-tradeoff" | "dynamic-hdr-protected" | "ambiguous-hdr-metadata" | "legacy-unspecified";
export type PreservationDispositionCode = "optimal-retain" | "upgrade-recommended" | "replace-required" | "manual-review";
export type PreservationEvidence = {
  provenance: "tdarr-flow" | "tdarr-job-report";
  quality: "exact" | "partial";
  tdarrJobId?: string | null;
  metric?: "vmaf" | "xpsnr" | null;
  threshold?: number | null;
  cqMin?: number | null;
  cqMax?: number | null;
  maximumSourcePercent?: number | null;
  sampleCount?: number | null;
  sampleDurationSeconds?: number | null;
  observations?: Array<{ cq: number; score: number; predictedSourcePercent: number }>;
};
export type QualityDisposition<TCode extends string> = { code: TCode; label: string; summary: string; tone: MediaDecisionTone; reasonCode?: string; reasonLabel?: string };
export type Av1HealthStatus = "reference-verified" | "reference-failed" | "no-anomalies" | "inspect" | "probable-loss" | "technical-failure" | "not-assessed" | "not-av1";
export type QualityEvidenceKind = "reference-verified" | "measured-retain" | "indicative-checked" | "legacy-unverified" | "other";
export type Av1Health = {
  status: Av1HealthStatus;
  mode: "reference" | "no-reference" | "metadata" | "not-applicable";
  label: string;
  summary: string;
  confidence: "none" | "low" | "medium" | "high";
  risk: number;
  reasons: string[];
  cohort: string | null;
  cohortSize: number;
  densityPercentile: number | null;
  metric: "vmaf" | "xpsnr" | null;
  metricScore: number | null;
  evidenceScope: "sampled-aggregate" | "full-file" | null;
  sampleCount: number | null;
  sampleDurationSeconds: number | null;
  streamValidationPassed: boolean | null;
};

export type QualityLibraryIdentity = {
  mediaId: number;
  posterUrl: string | null;
  sourceUpgrade: null | {
    status: "requested" | "searching" | "detected" | "failed" | "cancelled";
    requestedAt: string;
    detectedAt: string | null;
    baselinePath: string;
    baselineSizeBytes: number | null;
    baselineImportedAt: string | null;
  };
};

export type QualityAuditItem = {
  library?: QualityLibraryIdentity;
  id: string;
  auditVersion: string;
  path: string;
  name: string;
  sizeBytes: number;
  durationSeconds: number;
  codec: string;
  profile: string;
  width: number;
  height: number;
  fps: number;
  bitDepth: number;
  hdrType: string;
  playbackCompatibility?: {
    status: "hdr10-base" | "dolby-vision-only" | "review" | "not-assessed" | "not-dolby-vision";
    label: string; summary: string; profile: number | null; compatibilityId: number | null; baseLayerPresent: number | null;
  };
  videoBitrateBps: number;
  equivalentH264Bppf: number;
  sourceTier: string;
  audioCodecs: string;
  maxAudioChannels: number;
  subtitleStreams: number;
  deepAnalyzed: boolean;
  blockMean: number | null;
  blurMean: number | null;
  qualityScore: number;
  redownloadPriority: number;
  priorityLabel: "GEEN" | "LAAG" | "MIDDEL" | "HOOG" | "ZEER HOOG" | "KRITIEK";
  sourceConfidence: "high" | "medium" | "low";
  recommendation: string;
  reasons: string;
  probeError: string;
  preservationReason?: PreservationReasonCode | null;
  preservationDetail?: string | null;
  preservationEvidence?: PreservationEvidence | null;
  workflowLane: QualityWorkflowLane;
  decision: MediaDecision;
  sourceDisposition: QualityDisposition<SourceDispositionCode>;
  codecDisposition: QualityDisposition<CodecDispositionCode>;
  av1Health: Av1Health;
  evidence: { kind: QualityEvidenceKind; label: string; summary: string };
  collectionId: string;
  collectionKind: QualityCollectionKind;
  collectionTitle: string;
  collectionSubtitle: string;
};

export type QualityCollection = {
  library?: Pick<QualityLibraryIdentity, "mediaId" | "posterUrl">;
  id: string;
  kind: QualityCollectionKind;
  title: string;
  subtitle: string;
  total: number;
  sizeBytes: number;
  hdr: number;
  deepAnalyzed: number;
  maxPriority: number;
  averagePriority: number;
  codecs: Array<{ label: string; count: number }>;
  decisions: Array<Pick<MediaDecision, "code" | "label" | "tone"> & { count: number }>;
  pilotItems: Array<Pick<QualityAuditItem, "id" | "name" | "codec" | "hdrType" | "sourceTier" | "sizeBytes">>;
};

export type QualityAdvice = {
  verdict: "transcode" | "keep" | "reacquire-first" | "inspect" | "insufficient-evidence";
  worthTranscoding: boolean;
  confidence: "low" | "medium" | "high";
  summary: string;
  rationale: string;
  evidence: string[];
  risks: string[];
  expectedSavingsLow: number;
  expectedSavingsHigh: number;
  settingsNotes: string;
};

export type OllamaStatus = {
  configured: boolean;
  reachable: boolean;
  model: string | null;
  modelAvailable: boolean;
  error: string | null;
};

export type QualityIntelligenceReport = {
  itemKey: string;
  advisoryOnly: true;
  deterministic: QualityAdvice;
  ai: null | {
    itemKey: string;
    model: string;
    inputHash: string;
    analysis: QualityAdvice;
    generatedAt: string;
    updatedAt: string;
    feedback: null | {
      decision: "transcode" | "keep" | "reacquire" | "defer";
      rating: "useful" | "needs-adjustment";
      note: string;
      updatedAt: string | null;
    };
  };
  aiStale: boolean;
  ollama: OllamaStatus;
};

export type QualityRecommendationReview = {
  recommendationKey: string;
  fingerprint: string;
  category: string;
  title: string;
  proposedChange: string;
  decision: "accepted" | "rejected";
  note: string;
  decidedAt: string;
  updatedAt: string;
};

export type QualityRecommendation = {
  key: string;
  category: "quality-target" | "routing" | "source-policy" | "efficiency" | "measurement";
  title: string;
  rationale: string;
  evidence: string;
  confidence: "low" | "medium" | "high";
  proposedChange: string;
  minimumSampleSize: number;
  review: QualityRecommendationReview | null;
};

export type QualityCorpusReport = {
  counts: {
    assessed: number;
    nonAv1: number;
    reacquireReview: number;
    generated: number;
    feedback: number;
    useful: number;
    needsAdjustment: number;
  };
  cohorts: Array<{
    codec: string;
    hdrType: string;
    sourceTier: string;
    cq: string;
    samples: number;
    passRatePercent: number;
    averageSavingPercent: number | null;
  }>;
  fingerprint: string;
  analysis: null | {
    model: string;
    sampleCount: number;
    summary: string;
    suggestions: QualityRecommendation[];
    generatedAt: string;
  };
  ollama: OllamaStatus;
  safety: string;
};

export type QualityReportsModule = {
  summary: {
    itemReports: number;
    feedback: number;
    pendingRecommendations: number;
    acceptedRecommendations: number;
    rejectedRecommendations: number;
  };
  recommendations: QualityRecommendation[];
  reviewHistory: QualityRecommendationReview[];
  recentReports: Array<{
    itemKey: string;
    path: string;
    model: string;
    verdict: QualityAdvice["verdict"];
    worthTranscoding: boolean;
    confidence: QualityAdvice["confidence"];
    summary: string;
    generatedAt: string;
    updatedAt: string;
    feedback: null | {
      decision: "transcode" | "keep" | "reacquire" | "defer";
      rating: "useful" | "needs-adjustment";
      note: string;
      updatedAt: string | null;
    };
  }>;
  model: string | null;
  ollama: OllamaStatus;
  safety: string;
};

export type QualityWorkflowState = "assessment-pending" | "source-review" | "ready-to-encode" | "processing" | "av1-existing" | "qc-pending" | "verified" | "preserved" | "qc-failed" | "exception";

export type QualityControlItem = {
  mediaId: number | null;
  reportItemId: string | null;
  title: string;
  path: string;
  codec: string;
  resolution: string;
  hdrType: string;
  sourceTier: string;
  sourceConfidence: "high" | "medium" | "low" | null;
  actionPriority: number | null;
  recommendation: string | null;
  reasons: string | null;
  workflowState: QualityWorkflowState;
  policyReevaluation?: "dynamic-hdr-to-hdr10" | null;
  preservationDisposition?: null | { code: PreservationDispositionCode; label: string; summary: string; nextAction: string; reasonCode: string; reasonLabel: string };
  latestRun: null | {
    externalRunId: string;
    state: string;
    encoder: string | null;
    cq: number | null;
    preset: string | null;
    sourceSizeBytes: number | null;
    outputSizeBytes: number | null;
    savingPercent: number | null;
    startedAt: string | null;
    completedAt: string | null;
    updatedAt: string | null;
    error: string | null;
    preservationReason?: PreservationReasonCode | null;
    preservationDetail?: string | null;
    preservationEvidence?: PreservationEvidence | null;
    comparisonCount: number;
    comparisonFailures: number;
    comparisonMetric?: "vmaf" | "xpsnr" | null;
    comparisonScore?: number | null;
    evidenceScope?: "sampled-aggregate" | "full-file" | null;
    sampleCount?: number | null;
    sampleDurationSeconds?: number | null;
    streamValidationPassed: boolean | null;
    failureCode?: string | null;
    failureStage?: string | null;
    failureDetail?: string | null;
    failureRetryable?: boolean | null;
    pipelineVersion?: string | null;
    policyVersion?: string | null;
  };
};

export type QualityControlWorkspace = {
  generatedAt: string;
  cache?: {
    stale: boolean;
    refreshing: boolean;
    refreshedAt: string | null;
  };
  summary: {
    total: number;
    states: Record<QualityWorkflowState, number>;
    needsAttention: number;
    unlinkedEvidence: number;
    assessedPercent: number;
    verifiedPercent: number;
    /** Every file by its decision; the open ones add up to the decide stage of the lifecycle. */
    decisions?: Partial<Record<MediaDecisionCode, number>>;
  };
  review: QualityControlItem[];
  ready: QualityControlItem[];
  processing: QualityControlItem[];
};

export type TdarrQueueItem = {
  artwork?: {mediaId:number;path:string;posterUrl:string} | null;
  id: number;
  batchId: string;
  mediaId: number;
  externalRunId: string;
  title: string;
  sourcePath: string;
  tdarrPath: string;
  tdarrLibraryId: string;
  tdarrLibraryName: string;
  sourceSizeBytes?: number | null;
  sourceCodec?: string | null;
  status: "submitted" | "scanning" | "queued" | "processing" | "completed" | "failed" | "unknown";
  terminalOutcome?: "retained" | "completed" | "failed" | null;
  tdarrStatus: string | null;
  submittedAt: string;
  lastCheckedAt: string | null;
  error: string | null;
  laterOutcome?: { queueItemId: number; outcome: "completed" | "retained"; at: string | null } | null;
  failureCause?: { reasonCode: string; summary: string; detail: string | null; action: string | null; jobId: string | null } | null;
};

/** Unraid data-disk health from `/proc/mdstat` (backend `unraidArrayState.ts`). `known` false: not on Unraid. */
export type ArrayState = { known: boolean; dataHealthy: boolean; problems: Array<{ slot: number; disk: string; status: string }> };

/** One reading of the last hour (backend `processingHistory.ts`); null is an absent reading, never a zero. */
export type ProcessingSample = { at: string; encoder: number | null; gpu: number | null; fps: number | null; active: number };

export type TdarrWorkspace = {
  /** The last hour of GPU and speed readings, kept by the backend; absent on an older backend. */
  history?: { windowMinutes: number; samples: ProcessingSample[] };
  /** Display only; absent when the backend has no reader. */
  arrayState?: ArrayState;
  globalPause?: { paused: boolean | null; reason: "manual" | "cache" | null; checkedAt: string | null; stale: boolean; error: string | null };
  activityWarnings?: Array<{ id:string;title:string;message:string;severity:"warning";workerId:string;nodeId:string;file:string;phase:string;observedSince:string;checkedAt:string;href:"/processing" }>;
  configured: boolean;
  reachable: boolean;
  status?: string;
  version?: string | null;
  checkedAt?: string;
  libraries?: Array<{ id: string; name: string; folder: string }>;
  nodes?: Array<{
    id: string;
    name: string;
    paused: boolean;
    workers: number;
    activeWorkers: number;
    gpuWorkers: number;
    cpuWorkers: number;
    healthCheckWorkers: number;
    active: Array<{
      id: string;
      type: string;
      file: string | null;
      progress: number | null;
      fps: number | null;
      eta: string | null;
      stage: string | null;
      startedAt: string | null;
      sourceSizeBytes: number | null;
      outputSizeBytes: number | null;
    }>;
  }>;
  gpu?: {
    configured: boolean;
    available: boolean;
    updatedAt: string | null;
    devices: Array<{
      id: string; name: string; utilization: number; memoryUsedMb: number; memoryTotalMb: number;
      temperatureC: number; powerDrawW: number; powerLimitW: number; encoderUtilization: number;
      decoderUtilization: number; fanSpeed: number | null;
    }>;
    error: string | null;
  };
  qualityReporting?: {
    ready: boolean;
    configuredFlows: number;
    requiredFlows: number;
    missingLibraries: string[];
    error: string | null;
    flowContracts?: Array<{
      id: string;
      sha256: string;
      fingerprintAlgorithm: "sha256-canonical-json-v1";
      reporterVersion: string | null;
      adaptiveCodeSha256: string | null;
      encodeFailureGuards: { xerror: boolean; emptyOutput: boolean; emptyOutputExceptAttachments?: boolean };
    }>;
  };
  problems?: Array<{
    jobId: string;
    file: string;
    title: string;
    libraryId: string | null;
    nodeName: string | null;
    status: "error" | "cancelled";
    startedAt: string;
    completedAt: string | null;
    durationSeconds: number | null;
    reasonCode: "webhook-timeout" | "quality-threshold" | "quality-gate" | "source-changed" | "quality-analysis" | "arr-notify" | "encoder" | "source-damaged" | "source-irregular" | "storage-full" | "gpu-memory" | "cancelled" | "unknown";
    summary: string;
    technicalDetail: string | null;
    action: string;
    reportAvailable: boolean;
  }>;
  problemDiagnostics?: { configured: boolean; available: boolean; error: string | null };
  automation?: {
    enabled: boolean;
    status: "disabled" | "idle" | "running" | "attention";
    intervalMs: number;
    batchSize: number;
    maxActive: number;
    active: number;
    pendingReady: number;
    blockedItems: number;
    lastRunAt: string | null;
    lastSubmitted: number;
    lastBatchId: string | null;
    lastError: string | null;
    /** Which gate already shows `lastError` (backend `tdarrAutomationService`). */
    lastErrorCode?: "array" | "paused" | "storage" | "gpu" | null;
    settings?: {
      enabled: boolean;
      batchSize: number;
      maxActive: number;
      perCollectionLimit: number;
      maintenanceStart: string | null;
      maintenanceEnd: string | null;
      updatedAt: string | null;
    };
    maintenanceActive?: boolean;
    selectionStrategy?: "balanced" | "quality-yield";
    storage?: {
      availableBytes: number | null;
      totalBytes: number | null;
      minimumFreeBytes?: number;
      reservedForBatchBytes: number;
      safe: boolean;
      /** Free space of the whole share when `availableBytes` counts only what may still be allocated. */
      filesystemFreeBytes?: number | null;
      /** A reason no other free space solves: a full pool, or a replacement that just ran out of space. */
      blocker?: string | null;
    };
    forecast?: {
      averageEncodeSeconds: number | null;
      estimatedDrainReason?: "queue-cohort-unknown";
      timingCohorts?: Array<{
        sourceCodec: string;
        qualityMetric: string;
        sampleCount: number;
        latestAt: string | null;
        endToEndSecondsP10: number | null;
        endToEndSecondsP90: number | null;
        qualification: "comparable" | "not-comparable";
        qualificationReasons: string[];
      }>;
      timingSampleCount?: number;
      timingLatestAt?: string | null;
      timingWindowDays?: number;
      encodeSecondsP10?: number | null;
      encodeSecondsP90?: number | null;
      completed24h: number;
      retained: number;
      completed: number;
      verifiedConversions: number;
      sourceBytes: number;
      outputBytes: number;
      savedBytes: number;
      savingPercent: number | null;
      estimatedDrainSeconds: number | null;
    };
  } | null;
  sourceAutopilot?: {
    enabled: boolean;
    status: "disabled" | "idle" | "running" | "attention";
    intervalMs: number;
    candidateCount: number;
    eligibleCount: number;
    dailyUsed: number;
    lastRunAt: string | null;
    lastSearched: number;
    lastError: string | null;
    settings: {
      enabled: boolean;
      minimumPriority: number;
      maxSearchesPerRun: number;
      maxSearchesPerDay: number;
      cooldownDays: number;
      updatedAt: string | null;
    };
    preview: Array<{
      reportItemId: string; mediaId: number; title: string; collectionTitle: string;
      source: "sonarr" | "radarr"; sourceTier: string; priority: number; reason: string;
    }>;
  } | null;
  queue: TdarrQueueItem[];
  funnel?: {
    assessed: number; replace: number; upgradeRecommended: number; review: number; ready: number; active: number; verification: number;
    verified: number; preserved: number; optimalRetain: number; existingAv1: number; failed: number; total: number;
  } | null;
  alerts?: Array<{ id: string; severity: "info" | "warning" | "critical"; title: string; message: string; action: string }>;
  sourceUpgrades?: Array<{
    id: number; mediaId: number; source: "sonarr" | "radarr"; instanceId: string; externalMediaId: string;
    title: string; status: "requested" | "searching" | "detected" | "failed" | "cancelled";
    requestedAt: string; detectedAt: string | null; detail: string | null;
  }>;
  error: string | null;
};

export type QualityActivity = {
  available: boolean;
  status: "idle" | "running" | "stale" | "completed" | "failed";
  phase: "metadata" | "deep" | "publishing" | "idle";
  phaseLabel: string;
  completed: number;
  total: number;
  percent: number;
  currentFile: string | null;
  startedAt: string | null;
  updatedAt: string | null;
  elapsedSeconds: number | null;
  etaSeconds: number | null;
  throughputPerHour: number | null;
  freshnessSeconds: number | null;
};

export type LiveOperations = {
  generatedAt: string;
  audit: QualityActivity;
  tdarr: TdarrWorkspace | null;
};

export type StatisticsDistribution = {
  key: string;
  files: number;
  bytes: number;
  percent: number;
};

export type StatisticsPayload = {
  generatedAt: string;
  cache?: { stale: boolean; refreshing: boolean; refreshedAt: string | null };
  library: {
    logicalRecords: number;
    physicalFiles: number;
    totalBytes: number;
    av1Files: number;
    nonAv1Files: number;
    av1Percent: number;
    multiEpisodeFiles: number;
    sharedReferences: number;
  };
  distributions: {
    codecs: StatisticsDistribution[];
    sources: StatisticsDistribution[];
    resolutions: StatisticsDistribution[];
    sourceTiers: StatisticsDistribution[];
    hdr: StatisticsDistribution[];
  };
  assessment: {
    assessed: number;
    assessedPercent: number;
    deepAnalyzed: number;
    review: number;
    hdr: number;
    generatedAt: string | null;
  };
  processing: {
    runs: number;
    completed: number;
    preserved: number;
    failed: number;
    active: number;
    verifiedConversions: number;
    sourceBytes: number;
    outputBytes: number;
    savedBytes: number;
    averageSavingPercent: number | null;
    preservationReasons: StatisticsDistribution[];
  };
  quality: {
    measuredRuns: number;
    comparisonFailures: number;
    averageVmaf: number | null;
    sampledRuns?: number;
    fullFileRuns?: number;
    validatedRuns: number;
    validationFailures: number;
    calibrationState: "cold-start" | "pilot" | "learning";
    evidence: { currentAv1: number; platformVerified: number; platformManaged: number; managedWithoutVmaf: number; legacyUnverified: number };
    vmafDistribution: StatisticsDistribution[];
  };
  workflow: {
    total: number; needsAttention: number; assessmentPending: number; replaceSource: number; upgradeRecommended: number; manualReview: number; ready: number;
    processing: number; verificationPending: number; verified: number; preserved: number; optimalRetain: number; existingAv1: number; failed: number;
  } | null;
  sourceUpgrades: { searching: number; detected: number; failed: number };
  trend: Array<{
    day: string;
    retained?: number;
    runs: number;
    completed: number;
    failed: number;
    savedBytes: number;
  }>;
  vmafTrend: Array<{ day: string; measured: number; averageScore: number | null; minimumScore: number | null; failed: number }>;
  recentQualityRuns: Array<{
    externalRunId: string;
    title: string;
    sourcePath: string;
    completedAt: string;
    sourceCodec: string | null;
    outputCodec: string | null;
    pipelineVersion: string | null;
    policyVersion: string | null;
    outputGenerationKey: string | null;
    terminalOutcome: string | null;
    sourceSizeBytes: number | null;
    outputSizeBytes: number | null;
    savingPercent: number | null;
    meanScore: number;
    percentile1: number | null;
    percentile5: number | null;
    passed: boolean;
    evidenceScope: string | null;
    sampleCount: number | null;
    sampleDurationSeconds: number | null;
    validationPassed: boolean | null;
    currentGeneration: boolean;
  }>;
};

export type QualityReportWorkspace = {
  available: boolean;
  auditVersion: string | null;
  generatedAt: string | null;
  page: PageMeta;
  /** `groups`: titles and files per urgency group over every filtered title. */
  collectionPage: { hasMore: boolean; limit: number; returned: number; total: number; groups?: Partial<Record<"proven-playback" | "source-required" | "review" | "optional" | "other", { titles: number; files: number }>> };
  summary: {
    candidates: number;
    deepAnalyzed: number;
    errors: number;
    hdr: number;
    review: number;
    total: number;
    workflows: Record<QualityWorkflowLane, number>;
    decisions: Record<MediaDecisionCode, number>;
    sourceDispositions: Record<SourceDispositionCode, number>;
    codecDispositions: Record<CodecDispositionCode, number>;
    playback?: Record<NonNullable<QualityAuditItem["playbackCompatibility"]>["status"], number>;
    sourceReasons?: Array<{ code: string; label: string; count: number; disposition: SourceDispositionCode }>;
    av1Health: Record<Av1HealthStatus, number>;
    evidence: Record<QualityEvidenceKind, number>;
  };
  items: QualityAuditItem[];
  collections: QualityCollection[];
  selectedItem: QualityAuditItem | null;
};

export type QualityPilotSelection = {
  requested: string[];
  items: QualityControlItem[];
  ready: QualityControlItem[];
  blocked: QualityControlItem[];
  missing: string[];
};

export type QualityReportFilters = {
  codec: string;
  collection: string | null;
  deep: "all" | "yes" | "no";
  hdr: string;
  minPriority: number;
  mediaKind: "all" | "series" | "movies";
  search: string;
  sort: "priority" | "quality" | "name" | "size" | "files";
  direction: "asc" | "desc";
  workflow: "all" | QualityWorkflowLane;
  decision: "all" | MediaDecisionCode;
  sourceReason?: string;
  playback?: "all" | NonNullable<QualityAuditItem["playbackCompatibility"]>["status"];
  av1Health: "all" | Av1HealthStatus;
  evidence: "all" | QualityEvidenceKind;
};

export type IntegrationCard = {
  id: string;
  kind: "sonarr" | "radarr" | "tdarr" | "gpu" | "quality-audit" | "ollama";
  label: string;
  explanation: string;
  state: "connected" | "attention" | "off" | "untested";
  lastSuccessAt: string | null;
  detail: string | null;
  host: string | null;
  testable: boolean;
  lastTest: { ok: boolean; detail: string; version: string | null; latencyMs: number; checkedAt: string } | null;
};

export type WallFilm = {
  id: number;
  title: string;
  year: string | null;
  bytes: number;
  status: "av1" | "non-av1" | "unknown";
  codec: "av1" | "h265" | "h264" | "other" | "unknown";
  posterUrl: string | null;
  resolution: string | null;
};

export type WallSeries = {
  id: string;
  title: string;
  /** Logical episode count, the same as episodeCount in /series. */
  episodes: number;
  bytes: number;
  av1Bytes: number;
  hevcBytes: number;
  h264Bytes: number;
  otherBytes: number;
  unknownBytes: number;
  posterUrl: string | null;
};

export type LibraryWallPayload = {
  generatedAt: string;
  totals: {
    bytes: number;
    av1Bytes: number;
    hevcBytes: number;
    h264Bytes: number;
    otherBytes: number;
    unknownBytes: number;
    films: { count: number; bytes: number };
    series: { count: number; bytes: number };
  };
  films: WallFilm[];
  series: WallSeries[];
  unsized: { films: number; episodes: number };
};
