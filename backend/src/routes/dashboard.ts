import type { Codec, CodecStatus } from "../domain/media";
import type { ImportPipelineEvidence } from "../domain/importPipeline";
import type { PriorityBand } from "../domain/priorityScoring";
import type { MediaSource, MediaType } from "../repositories/mediaRepository";
import type { QualityLibraryEvidence } from "../repositories/qualityControlRepository";
import type { SyncStateStatus } from "../repositories/syncStateRepository";

export type DashboardSyncStatus = SyncStateStatus | "degraded";

export type DashboardSummary = {
  total: number;
  av1: number;
  nonAv1: number;
  unknown: number;
};

export type DashboardImportLifecycleStage =
  | "action-needed"
  | "audit-pending"
  | "native-av1"
  | "preserved"
  | "processing"
  | "queued"
  | "ready"
  | "verification-pending"
  | "verified";

export type DashboardImportLifecycle = {
  detail: string;
  label: string;
  reportItemId: string | null;
  stage: DashboardImportLifecycleStage;
};

export type DashboardItem = {
  id: number;
  source: MediaSource;
  instanceId?: string;
  mediaType: MediaType;
  title: string;
  secondaryTitle?: string | null;
  codecRaw?: string | null;
  codecNormalized?: Codec;
  status: CodecStatus;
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
  lifecycle?: DashboardImportLifecycle;
  qualityEvidence?: QualityLibraryEvidence;
  importPipeline?: ImportPipelineEvidence;
  hdrType?: string | null;
  workflowState?: string | null;
};

export type DashboardSyncState = {
  status: DashboardSyncStatus;
  lastFullSyncAt: string | null;
  lastSuccessfulUpdateAt?: string | null;
  lastError: string | null;
};

export type DashboardWebhookStatus = "failed" | "pending" | "processed";

export type DashboardWebhookEvent = {
  eventKind?: "natural" | "test";
  id: number;
  source: MediaSource;
  eventType: string;
  externalId: string;
  mediaTitle?: string | null;
  mediaPath?: string | null;
  receivedAt: string;
  processedAt: string | null;
  processingDurationMs: number | null;
  status: DashboardWebhookStatus;
};

export type DashboardSourceOperations = {
  trackedFiles: number;
  webhookTotal: number;
  webhookPending: number;
  webhookProcessed: number;
  webhookFailed: number;
  latestNaturalWebhookAt?: string | null;
  latestNaturalWebhookEventType?: string | null;
  latestNaturalWebhookStatus?: DashboardWebhookStatus | null;
  naturalWebhookProcessed?: number;
  testWebhookProcessed?: number;
  latestWebhookAt: string | null;
  latestWebhookEventType: string | null;
  latestWebhookStatus: DashboardWebhookStatus | null;
};

export type SavedWorkflowView = {
  count: number;
  description: string;
  filters: {
    codec?: Codec;
    mediaType?: MediaType;
    minSizeBytes?: number;
    source?: MediaSource;
    status?: CodecStatus;
  };
  id: "h265-backlog" | "large-h265" | "movies-to-convert" | "unknown-codecs";
  label: string;
  route: "films" | "priorities";
  tone: CodecStatus;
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

export type DashboardPayload = {
  summary: DashboardSummary;
  items: DashboardItem[];
  conversionInsights?: ConversionInsights;
  fetchedAt: string | null;
  syncState: DashboardSyncState;
  operations: DashboardOperations;
  /** Optional bounded import activity for legacy payload adapters. */
  recentImports?: DashboardItem[];
  savedViews?: SavedWorkflowView[];
  warnings: string[];
};

function createEmptySourceOperations(): DashboardSourceOperations {
  return {
    trackedFiles: 0,
    webhookTotal: 0,
    webhookPending: 0,
    webhookProcessed: 0,
    webhookFailed: 0,
    latestNaturalWebhookAt: null,
    latestNaturalWebhookEventType: null,
    latestNaturalWebhookStatus: null,
    latestWebhookAt: null,
    latestWebhookEventType: null,
    latestWebhookStatus: null,
    naturalWebhookProcessed: 0,
    testWebhookProcessed: 0,
  };
}

export type DashboardRouteDeps = {
  listDashboard: () => Promise<DashboardPayload> | DashboardPayload;
};

export function createEmptyDashboardPayload(): DashboardPayload {
  return {
    summary: {
      total: 0,
      av1: 0,
      nonAv1: 0,
      unknown: 0,
    },
    items: [],
    fetchedAt: null,
    syncState: {
      status: "idle",
      lastFullSyncAt: null,
      lastSuccessfulUpdateAt: null,
      lastError: null,
    },
    operations: {
      runtime: {
        frontendPollMs: 15000,
        fullResyncIntervalMs: 300000,
        webhookPaths: {
          radarr: "/api/webhooks/radarr",
          sonarr: "/api/webhooks/sonarr",
        },
      },
      sources: {
        radarr: createEmptySourceOperations(),
        sonarr: createEmptySourceOperations(),
      },
      webhooks: {
        total: 0,
        pending: 0,
        processed: 0,
        failed: 0,
        natural: 0,
        test: 0,
        recent: [],
      },
    },
    savedViews: [],
    warnings: [],
  };
}
