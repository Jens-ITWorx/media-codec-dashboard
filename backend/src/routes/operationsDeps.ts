import type { MediaSelector } from "../domain/mediaSelector";
import type { TdarrClient } from "../integrations/tdarrClient";
import type { StructuredLogger } from "../logger";
import type {
  ConversionBatch,
  ConversionBatchStatus,
  QueueDecision,
  QueueDisposition,
  ReconciledConversionBatchStatus,
  SourceProblem,
  SourceUpgradeRequest,
} from "../repositories/operationsRepository";
import type { BackupInfo } from "../services/backupService";
import type { ProcessingHistory } from "../services/processingHistory";
import type { QualityRetryService } from "../services/qualityRetryService";
import type { SourceAutopilotService } from "../services/sourceAutopilotService";
import type { TdarrAutomationService } from "../services/tdarrAutomationService";
import type { TdarrQueueService } from "../services/tdarrQueueService";
import type { RecoverySourceCheck } from "../services/tdarrRecoveryReviewService";
import type { ArrayState } from "../services/unraidArrayState";

type OperationsRepository = {
  listSyncRuns: (limit?: number) => unknown[];
  listSnapshots: (limit?: number) => unknown[];
  getDecision: (mediaId: number) => QueueDecision | undefined;
  listDecisions: () => unknown[];
  saveDecision: (mediaId: number, disposition: QueueDisposition, note: string | null, updatedAt: string) => void;
  removeDecision: (mediaId: number) => void;
  listNotifications: (limit?: number) => unknown[];
  getNotificationRules: () => unknown;
  saveNotificationRules: (input: { backlogCountThreshold: number | null; syncFailureEnabled: boolean; updatedAt: string }) => void;
  acknowledgeNotification: (id: number, acknowledgedAt: string) => void;
  addIntegrationAudit: (input: { integration: string; action: string; itemCount: number; status: "previewed" | "submitted" | "failed"; createdAt: string; detail?: string }) => void;
  listIntegrationAudit: (limit?: number) => unknown[];
  getOrCreateConversionBatch: (input: { batchId: string; selectionHash: string; mediaIds: number[]; status: ConversionBatchStatus; createdAt: string; payloadJson: string; detail?: string }) => ConversionBatch;
  findConversionBatchByHash: (selectionHash: string) => ConversionBatch | undefined;
  findConversionBatch: (batchId: string) => ConversionBatch | undefined;
  claimConversionBatch: (batchId: string, claimedAt: string, payloadJson: string) => ConversionBatch | undefined;
  finishConversionBatchAttempt: (batchId: string, status: "submitted" | "failed" | "indeterminate", updatedAt: string, detail?: string) => void;
  reconcileConversionBatch: (batchId: string, status: ReconciledConversionBatchStatus, reconciledAt: string, detail: string) => ConversionBatch | undefined;
  createSourceUpgradeRequest?: (input: { mediaId: number; source: "sonarr" | "radarr"; instanceId: string; externalMediaId: string; title: string; baselinePath: string; baselineSizeBytes: number | null; baselineImportedAt: string | null; requestedAt: string; detail?: string | null }) => SourceUpgradeRequest;
  updateSourceUpgradeRequest?: (id: number, status: SourceUpgradeRequest["status"], detail: string | null, detectedAt?: string | null) => void;
  listSourceUpgradeRequests?: (limit?: number) => SourceUpgradeRequest[];
  reconcileSourceUpgradeRequests?: (detectedAt: string) => number;
  listSourceProblems?: (limit?: number) => SourceProblem[];
  getUnresolvedConversionTargets?: () => { mediaIds: Set<number>; sourcePaths: Set<string>; tdarrPaths: Set<string> };
};

export type OperationsRouteDeps = {
  repository: OperationsRepository;
  backupService: { list: () => BackupInfo[]; create: () => Promise<BackupInfo>; resolve: (name: string) => string | null; scheduleRestore: (name: string) => void };
  queueManualSync: () => boolean;
  syncRunning: () => boolean;
  securityPosture: { accessTokenConfigured: boolean; webhookSecretConfigured: boolean; publicBaseUrlConfigured: boolean; tlsConfigured: boolean; reverseProxyConfigured: boolean };
  conversionWebhookUrl?: string | null;
  /** The last hour of GPU and speed readings (in memory); shown as the processing line. */
  processingHistory?: ProcessingHistory;
  tdarr?: { client: TdarrClient; queueService: TdarrQueueService; automation?: TdarrAutomationService | null; qualityRetries?: QualityRetryService;
    encoderPasses?: import("../services/encoderPassService").EncoderPassService; recoveryProgress?: import("../services/recoveryProgressService").RecoveryProgressService;
    sourceExists?: RecoverySourceCheck;
    /** Unraid data-disk health, read once per review and once per `GET /tdarr` (see `readArrayState`). Absent: no guard, no field. */
    arrayState?: () => ArrayState } | null;
  sourceAutopilot?: SourceAutopilotService | null;
  getMediaItems: (selector?: MediaSelector) => Array<{
    id: number;
    title: string;
    path: string;
    source: string;
    status: string;
    codecNormalized: string;
    sizeBytes?: number | null;
    instanceId?: string;
    externalMediaId?: string;
    lastImportedAt?: string | null;
    updatedAt?: string;
  }>;
  getConversionEligibility: (mediaId: number) => {
    eligible: boolean;
    reason: string;
    state: string;
  };
  getQualitySummary?: () => {
    total: number;
    states: Record<string, number>;
    needsAttention: number;
    unlinkedEvidence: number;
    assessedPercent: number;
    verifiedPercent: number;
    decisions?: Record<string, number>;
  };
  prepareQualitySummary?: () => Promise<void>;
  fetchImpl?: typeof fetch;
  restartProcess?: () => void;
  integrations?: import("../services/integrationStatusService").IntegrationStatusService;
  sourceInstances?: Array<{ id: string; kind: "sonarr" | "radarr"; label: string; enabled: boolean }>;
  resolveQualityReportItem?: (reportItemId: string) => { mediaId: number | null; workflowState: string; recommendation: string | null; decisionCode?: string | null; sourceDispositionCode?: string | null } | null;
  searchSourceMedia?: (source: "sonarr" | "radarr", externalMediaId: string, instanceId: string) => Promise<{ commandId: number | null }>;
  logger?: StructuredLogger;
  /** Runs one recovery review this long after start, so the drawer has a previous review after a deploy. */
  recoveryReviewWarmupMs?: number | null;
  /** True once the server is stopping: the background review is then skipped. */
  isShuttingDown?: () => boolean;
};
