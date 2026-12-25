import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import type { PathMapping } from "./domain/pathMappings";

const pathMappingSchema = z.array(z.object({
  from: z.string().trim().min(1),
  to: z.string().trim().min(1),
}).strict()).max(32);

const configSchema = z.object({
  PORT: z.coerce.number().int().positive(),
  LISTEN_HOST: z.string().trim().min(1).optional(),
  SQLITE_PATH: z.string().min(1),
  SONARR_URL: z.string().url().optional(),
  SONARR_API_KEY_FILE: z.string().min(1).optional(),
  RADARR_URL: z.string().url().optional(),
  RADARR_API_KEY_FILE: z.string().min(1).optional(),
  FULL_RESYNC_INTERVAL_MS: z.coerce.number().int().positive(),
  FRONTEND_POLL_MS: z.coerce.number().int().positive(),
  ARTWORK_CACHE_DIR: z.string().min(1).optional(),
  QUALITY_REPORT_PATH: z.string().min(1).optional(),
  REMUX_ADVICE_PATH: z.string().min(1).optional(),
  QUALITY_RUNTIME_DIR: z.string().min(1).optional(),
  QUALITY_SCAN_RETENTION_COUNT: z.coerce.number().int().min(2).max(365).optional(),
  FRONTEND_DIST_PATH: z.string().min(1).optional(),
  APP_ACCESS_TOKEN_FILE: z.string().min(1).optional(),
  WEBHOOK_SHARED_SECRET_FILE: z.string().min(1).optional(),
  WEBHOOK_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().optional(),
  BACKUP_DIR: z.string().min(1).optional(),
  PUBLIC_BASE_URL: z.string().url().optional(),
  CONVERSION_WEBHOOK_URL: z.string().url().optional(),
  NOTIFY_URL_FILE: z.string().min(1).optional(),
  NOTIFY_TOKEN_FILE: z.string().min(1).optional(),
  NOTIFY_MIN_SEVERITY: z.enum(["info", "warning", "critical"]).optional(),
  TDARR_URL: z.string().url().optional(),
  TDARR_API_KEY_FILE: z.string().min(1).optional(),
  TDARR_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).optional(),
  TDARR_MIN_FREE_BYTES: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  TDARR_STORAGE_PATH: z.string().trim().min(1).optional(),
  GPU_TELEMETRY_WS_URL: z.string().url().optional(),
  TDARR_AUTO_QUEUE_ENABLED: z.enum(["true", "false"]).optional(),
  TDARR_AUTO_QUEUE_INTERVAL_MS: z.coerce.number().int().min(30_000).max(3_600_000).optional(),
  TDARR_AUTO_QUEUE_BATCH_SIZE: z.coerce.number().int().min(1).max(50).optional(),
  TDARR_AUTO_QUEUE_MAX_ACTIVE: z.coerce.number().int().min(1).max(200).optional(),
  TDARR_PATH_MAPPINGS_JSON: z.string().min(2).optional(),
  QUALITY_PATH_MAPPINGS_JSON: z.string().min(2).optional(),
  OLLAMA_URL: z.string().url().optional(),
  OLLAMA_MODEL: z.string().trim().min(1).max(160).optional(),
  OLLAMA_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).optional(),
  SONARR_INSTANCES_JSON: z.string().min(2).optional(),
  RADARR_INSTANCES_JSON: z.string().min(2).optional(),
  APP_ENV: z.enum(["development", "trusted-lan", "production"]).optional(),
  ALLOW_INSECURE_INTEGRATION_URLS: z.enum(["true", "false"]).optional(),
  NODE_ENV: z.string().optional(),
  SESSION_TTL_MS: z.coerce.number().int().min(300000).optional(),
  SESSION_MAX_LIFETIME_MS: z.coerce.number().int().min(300000).optional(),
  // "Dit apparaat onthouden": 0 turns it off; unset keeps 30 days idle, 90 days at most.
  SESSION_REMEMBER_TTL_MS: z.coerce.number().int().min(0).optional(),
  SESSION_REMEMBER_MAX_LIFETIME_MS: z.coerce.number().int().min(300000).optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
  WEBHOOK_EVENT_RETENTION: z.coerce.number().int().min(100).optional(),
  OPERATIONS_HISTORY_RETENTION: z.coerce.number().int().min(100).optional(),
  SNAPSHOT_RETENTION_DAYS: z.coerce.number().int().min(30).optional(),
  BACKUP_RETENTION_COUNT: z.coerce.number().int().min(3).max(365).optional(),
  BACKUP_INTERVAL_HOURS: z.coerce.number().int().min(1).max(168).optional(),
  ARR_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).optional(),
});

const arrInstanceSchema = z.array(z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  label: z.string().trim().min(1).max(80),
  url: z.string().url(),
  apiKeyFile: z.string().min(1),
}).strict()).min(1).superRefine((instances, context) => {
  const seenIds = new Set<string>();

  instances.forEach((instance, index) => {
    if (seenIds.has(instance.id)) {
      context.addIssue({
        code: "custom",
        message: `Duplicate Arr instance id: ${instance.id}`,
        path: [index, "id"],
      });
    }

    seenIds.add(instance.id);
  });
});

export type ArrInstanceConfig = z.infer<typeof arrInstanceSchema>[number];

export type Config = {
  port: number;
  listenHost: string;
  sqlitePath: string;
  sonarrUrl: string;
  sonarrApiKeyFile: string;
  radarrUrl: string;
  radarrApiKeyFile: string;
  fullResyncIntervalMs: number;
  frontendPollMs: number;
  artworkCacheDir: string;
  qualityReportPath: string;
  remuxAdvicePath: string;
  qualityRuntimeDir: string;
  qualityScanRetentionCount: number;
  frontendDistPath: string | null;
  appAccessTokenFile: string | null;
  webhookSharedSecretFile: string | null;
  webhookRateLimitPerMinute: number;
  backupDir: string;
  publicBaseUrl: string | null;
  conversionWebhookUrl: string | null;
  notifyUrlFile: string | null;
  notifyTokenFile: string | null;
  notifyMinSeverity: "info" | "warning" | "critical";
  tdarrUrl: string | null;
  tdarrApiKeyFile: string | null;
  tdarrRequestTimeoutMs: number;
  tdarrMinFreeBytes: number;
  tdarrStoragePath: string | null;
  gpuTelemetryWsUrl: string | null;
  tdarrAutoQueueEnabled: boolean;
  tdarrAutoQueueIntervalMs: number;
  tdarrAutoQueueBatchSize: number;
  tdarrAutoQueueMaxActive: number;
  tdarrPathMappings: PathMapping[];
  qualityPathMappings: PathMapping[];
  ollamaUrl: string | null;
  ollamaModel: string;
  ollamaRequestTimeoutMs: number;
  sonarrInstances: ArrInstanceConfig[];
  radarrInstances: ArrInstanceConfig[];
  appEnv: "development" | "trusted-lan" | "production";
  allowInsecureIntegrationUrls: boolean;
  sessionTtlMs: number;
  sessionMaxLifetimeMs: number;
  rememberedSessionTtlMs: number;
  rememberedSessionMaxLifetimeMs: number;
  trustedProxyHops: number;
  retention: { webhookEvents: number; operationsHistory: number; snapshots: number };
  backupRetentionCount: number;
  backupIntervalHours: number;
  arrRequestTimeoutMs: number;
};

export function parseConfig(raw: Record<string, string | undefined>): Config {
  const parsed = configSchema.parse(raw);
  const parsePathMappings = (label: string, value: string | undefined): PathMapping[] => {
    if (!value) return [];
    let decoded: unknown;
    try { decoded = JSON.parse(value); } catch { throw new Error(`${label} is malformed JSON`); }
    return pathMappingSchema.parse(decoded);
  };
  const parseInstances = (
    source: "Radarr" | "Sonarr",
    value: string | undefined,
    legacyUrl: string | undefined,
    legacyApiKeyFile: string | undefined,
  ): ArrInstanceConfig[] => {
    if (!value) {
      if (!legacyUrl || !legacyApiKeyFile) {
        throw new Error(`${source} requires either ${source.toUpperCase()}_INSTANCES_JSON or both legacy URL and API key file settings`);
      }

      return [{
        id: "default",
        label: source,
        url: legacyUrl,
        apiKeyFile: legacyApiKeyFile,
      }];
    }

    let decoded: unknown;
    try { decoded = JSON.parse(value); } catch { throw new Error("Arr instance JSON is malformed"); }
    return arrInstanceSchema.parse(decoded);
  };
  const sonarrInstances = parseInstances(
    "Sonarr",
    parsed.SONARR_INSTANCES_JSON,
    parsed.SONARR_URL,
    parsed.SONARR_API_KEY_FILE,
  );
  const radarrInstances = parseInstances(
    "Radarr",
    parsed.RADARR_INSTANCES_JSON,
    parsed.RADARR_URL,
    parsed.RADARR_API_KEY_FILE,
  );
  const appEnv = parsed.APP_ENV ?? (parsed.NODE_ENV === "production" ? "production" : "development");

  return {
    port: parsed.PORT,
    listenHost: parsed.LISTEN_HOST ?? (appEnv === "development" ? "127.0.0.1" : "0.0.0.0"),
    sqlitePath: parsed.SQLITE_PATH,
    sonarrUrl: parsed.SONARR_URL ?? sonarrInstances[0].url,
    sonarrApiKeyFile: parsed.SONARR_API_KEY_FILE ?? sonarrInstances[0].apiKeyFile,
    radarrUrl: parsed.RADARR_URL ?? radarrInstances[0].url,
    radarrApiKeyFile: parsed.RADARR_API_KEY_FILE ?? radarrInstances[0].apiKeyFile,
    fullResyncIntervalMs: parsed.FULL_RESYNC_INTERVAL_MS,
    frontendPollMs: parsed.FRONTEND_POLL_MS,
    artworkCacheDir: parsed.ARTWORK_CACHE_DIR ?? join(dirname(parsed.SQLITE_PATH), "artwork-cache"),
    qualityReportPath: parsed.QUALITY_REPORT_PATH ?? join(dirname(parsed.SQLITE_PATH), "quality-audit", "library-quality-audit.json"),
    remuxAdvicePath: parsed.REMUX_ADVICE_PATH ?? join(dirname(parsed.SQLITE_PATH), "remux-advice", "remux-advice.json"),
    qualityRuntimeDir: parsed.QUALITY_RUNTIME_DIR ?? join(dirname(parsed.SQLITE_PATH), "quality-runtime"),
    qualityScanRetentionCount: parsed.QUALITY_SCAN_RETENTION_COUNT ?? 8,
    frontendDistPath: parsed.FRONTEND_DIST_PATH ?? null,
    appAccessTokenFile: parsed.APP_ACCESS_TOKEN_FILE ?? null,
    webhookSharedSecretFile: parsed.WEBHOOK_SHARED_SECRET_FILE ?? null,
    webhookRateLimitPerMinute: parsed.WEBHOOK_RATE_LIMIT_PER_MINUTE ?? 120,
    backupDir: parsed.BACKUP_DIR ?? join(dirname(parsed.SQLITE_PATH), "backups"),
    publicBaseUrl: parsed.PUBLIC_BASE_URL ?? null,
    conversionWebhookUrl: parsed.CONVERSION_WEBHOOK_URL ?? null,
    notifyUrlFile: parsed.NOTIFY_URL_FILE ?? null,
    notifyTokenFile: parsed.NOTIFY_TOKEN_FILE ?? null,
    notifyMinSeverity: parsed.NOTIFY_MIN_SEVERITY ?? "warning",
    tdarrUrl: parsed.TDARR_URL ?? null,
    tdarrApiKeyFile: parsed.TDARR_API_KEY_FILE ?? null,
    tdarrRequestTimeoutMs: parsed.TDARR_REQUEST_TIMEOUT_MS ?? 15_000,
    tdarrMinFreeBytes: parsed.TDARR_MIN_FREE_BYTES ?? 32 * 1024 ** 3,
    tdarrStoragePath: parsed.TDARR_STORAGE_PATH ?? null,
    gpuTelemetryWsUrl: parsed.GPU_TELEMETRY_WS_URL ?? null,
    tdarrAutoQueueEnabled: parsed.TDARR_AUTO_QUEUE_ENABLED === "true",
    tdarrAutoQueueIntervalMs: parsed.TDARR_AUTO_QUEUE_INTERVAL_MS ?? 60_000,
    tdarrAutoQueueBatchSize: parsed.TDARR_AUTO_QUEUE_BATCH_SIZE ?? 10,
    tdarrAutoQueueMaxActive: parsed.TDARR_AUTO_QUEUE_MAX_ACTIVE ?? 10,
    tdarrPathMappings: parsePathMappings("TDARR_PATH_MAPPINGS_JSON", parsed.TDARR_PATH_MAPPINGS_JSON),
    qualityPathMappings: parsePathMappings("QUALITY_PATH_MAPPINGS_JSON", parsed.QUALITY_PATH_MAPPINGS_JSON),
    ollamaUrl: parsed.OLLAMA_URL ?? null,
    ollamaModel: parsed.OLLAMA_MODEL ?? "qwen3.5:9b",
    ollamaRequestTimeoutMs: parsed.OLLAMA_REQUEST_TIMEOUT_MS ?? 180_000,
    sonarrInstances,
    radarrInstances,
    appEnv,
    allowInsecureIntegrationUrls: parsed.ALLOW_INSECURE_INTEGRATION_URLS === "true",
    sessionTtlMs: parsed.SESSION_TTL_MS ?? 8 * 60 * 60 * 1000,
    sessionMaxLifetimeMs: parsed.SESSION_MAX_LIFETIME_MS ?? 7 * 24 * 60 * 60 * 1000,
    rememberedSessionTtlMs: parsed.SESSION_REMEMBER_TTL_MS ?? 30 * 24 * 60 * 60 * 1000,
    rememberedSessionMaxLifetimeMs: parsed.SESSION_REMEMBER_MAX_LIFETIME_MS ?? 90 * 24 * 60 * 60 * 1000,
    trustedProxyHops: parsed.TRUST_PROXY_HOPS ?? 0,
    retention: {
      webhookEvents: parsed.WEBHOOK_EVENT_RETENTION ?? 5_000,
      operationsHistory: parsed.OPERATIONS_HISTORY_RETENTION ?? 1_000,
      snapshots: parsed.SNAPSHOT_RETENTION_DAYS ?? 365,
    },
    backupRetentionCount: parsed.BACKUP_RETENTION_COUNT ?? 30,
    backupIntervalHours: parsed.BACKUP_INTERVAL_HOURS ?? 24,
    arrRequestTimeoutMs: parsed.ARR_REQUEST_TIMEOUT_MS ?? 60_000,
  };
}

export function readSecretFile(path: string): string {
  const secret = readFileSync(path, "utf8").trim();

  if (!secret) {
    throw new Error(`Secret file is empty or whitespace-only: ${path}`);
  }
  // Two lines, or UTF-16 text from a Windows editor: it would fail later as an invalid header or a refused key.
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(secret)) {
    throw new Error(`Secret file contains a line break or another control character: ${path}`);
  }

  return secret;
}
