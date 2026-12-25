import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseConfig, readSecretFile } from "../config";

describe("parseConfig", () => {
  it("parses numeric values and mounted secret file paths", () => {
    const config = parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      APP_ACCESS_TOKEN_FILE: "/run/secrets/app_access_token",
      WEBHOOK_SHARED_SECRET_FILE: "/run/secrets/webhook_shared_secret",
      WEBHOOK_RATE_LIMIT_PER_MINUTE: "60",
    });

    expect(config).toEqual({
      port: 4010,
      listenHost: "127.0.0.1",
      sqlitePath: "./data/dashboard.db",
      sonarrUrl: "http://sonarr.local:8989",
      sonarrApiKeyFile: "/run/secrets/sonarr_api_key",
      radarrUrl: "http://radarr.local:7878",
      radarrApiKeyFile: "/run/secrets/radarr_api_key",
      fullResyncIntervalMs: 1800000,
      gpuTelemetryWsUrl: null,
      frontendPollMs: 5000,
      frontendDistPath: null,
      artworkCacheDir: join("data", "artwork-cache"),
      qualityReportPath: join("data", "quality-audit", "library-quality-audit.json"),
      remuxAdvicePath: join("data", "remux-advice", "remux-advice.json"),
      qualityRuntimeDir: join("data", "quality-runtime"),
      qualityScanRetentionCount: 8,
      appAccessTokenFile: "/run/secrets/app_access_token",
      webhookSharedSecretFile: "/run/secrets/webhook_shared_secret",
      webhookRateLimitPerMinute: 60,
      backupDir: join("data", "backups"),
      publicBaseUrl: null,
      conversionWebhookUrl: null,
      notifyUrlFile: null,
      notifyTokenFile: null,
      notifyMinSeverity: "warning",
      tdarrUrl: null,
      tdarrApiKeyFile: null,
      tdarrRequestTimeoutMs: 15000,
      tdarrMinFreeBytes: 32 * 1024 ** 3,
      tdarrStoragePath: null,
      tdarrAutoQueueEnabled: false,
      tdarrAutoQueueIntervalMs: 60_000,
      tdarrAutoQueueBatchSize: 10,
      tdarrAutoQueueMaxActive: 10,
      tdarrPathMappings: [],
      qualityPathMappings: [],
      ollamaUrl: null,
      ollamaModel: "qwen3.5:9b",
      ollamaRequestTimeoutMs: 180_000,
      sonarrInstances: [{ id: "default", label: "Sonarr", url: "http://sonarr.local:8989", apiKeyFile: "/run/secrets/sonarr_api_key" }],
      radarrInstances: [{ id: "default", label: "Radarr", url: "http://radarr.local:7878", apiKeyFile: "/run/secrets/radarr_api_key" }],
      appEnv: "development",
      allowInsecureIntegrationUrls: false,
      sessionTtlMs: 28800000,
      sessionMaxLifetimeMs: 604800000,
      rememberedSessionTtlMs: 2592000000,
      rememberedSessionMaxLifetimeMs: 7776000000,
      trustedProxyHops: 0,
      retention: { webhookEvents: 5000, operationsHistory: 1000, snapshots: 365 },
      backupRetentionCount: 30,
      backupIntervalHours: 24,
      arrRequestTimeoutMs: 60000,
    });
  });

  it("accepts an optional frontend dist override for production hosting", () => {
    const config = parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      FRONTEND_DIST_PATH: "/app/frontend/dist",
    });

    expect(config.frontendDistPath).toBe("/app/frontend/dist");
  });

  it("parses explicit Tdarr and audit path mappings", () => {
    const config = parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      TDARR_URL: "http://tdarr.local:8265",
      TDARR_AUTO_QUEUE_ENABLED: "true",
      TDARR_STORAGE_PATH: "/tdarr-output",
      TDARR_AUTO_QUEUE_INTERVAL_MS: "120000",
      TDARR_AUTO_QUEUE_BATCH_SIZE: "8",
      TDARR_AUTO_QUEUE_MAX_ACTIVE: "16",
      TDARR_PATH_MAPPINGS_JSON: JSON.stringify([{ from: "/Series", to: "/mnt/media/Series" }]),
      QUALITY_PATH_MAPPINGS_JSON: JSON.stringify([{ from: "//nas/media/Series", to: "/Series" }]),
    });

    expect(config.tdarrUrl).toBe("http://tdarr.local:8265");
    expect(config.tdarrStoragePath).toBe("/tdarr-output");
    expect(config).toMatchObject({ tdarrAutoQueueEnabled: true, tdarrAutoQueueIntervalMs: 120_000, tdarrAutoQueueBatchSize: 8, tdarrAutoQueueMaxActive: 16 });
    expect(config.tdarrPathMappings).toEqual([{ from: "/Series", to: "/mnt/media/Series" }]);
    expect(config.qualityPathMappings).toEqual([{ from: "//nas/media/Series", to: "/Series" }]);
  });

  it("fails closed to production when NODE_ENV is production", () => {
    const config = parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      NODE_ENV: "production",
    });

    expect(config.appEnv).toBe("production");
  });

  it("preserves an explicit APP_ENV when NODE_ENV is production", () => {
    const config = parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      APP_ENV: "trusted-lan",
      NODE_ENV: "production",
    });

    expect(config.appEnv).toBe("trusted-lan");
    expect(config.listenHost).toBe("0.0.0.0");
  });

  it("preserves an explicit listen host", () => {
    const config = parseConfig({
      PORT: "4010",
      LISTEN_HOST: "127.0.0.2",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
    });

    expect(config.listenHost).toBe("127.0.0.2");
  });

  it("throws on invalid numeric values", () => {
    expect(() =>
      parseConfig({
        PORT: "not-a-number",
        SQLITE_PATH: "./data/dashboard.db",
        SONARR_URL: "http://sonarr.local:8989",
        SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
        RADARR_URL: "http://radarr.local:7878",
        RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
        FULL_RESYNC_INTERVAL_MS: "1800000",
        FRONTEND_POLL_MS: "5000",
      }),
    ).toThrowError(/PORT/);
  });

  it("throws on invalid Sonarr URL values", () => {
    expect(() =>
      parseConfig({
        PORT: "4010",
        SQLITE_PATH: "./data/dashboard.db",
        SONARR_URL: "not-a-url",
        SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
        RADARR_URL: "http://radarr.local:7878",
        RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
        FULL_RESYNC_INTERVAL_MS: "1800000",
        FRONTEND_POLL_MS: "5000",
      }),
    ).toThrowError(/SONARR_URL/i);
  });

  it("throws on non-positive interval values", () => {
    expect(() =>
      parseConfig({
        PORT: "4010",
        SQLITE_PATH: "./data/dashboard.db",
        SONARR_URL: "http://sonarr.local:8989",
        SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
        RADARR_URL: "http://radarr.local:7878",
        RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
        FULL_RESYNC_INTERVAL_MS: "0",
        FRONTEND_POLL_MS: "5000",
      }),
    ).toThrowError(/FULL_RESYNC_INTERVAL_MS|greater than 0|positive|Too small/i);
  });

  it("parses bounded retention, disk reserve and backup scheduling controls", () => {
    const config = parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      QUALITY_SCAN_RETENTION_COUNT: "12",
      TDARR_MIN_FREE_BYTES: "107374182400",
      BACKUP_INTERVAL_HOURS: "6",
    });

    expect(config).toMatchObject({
      qualityScanRetentionCount: 12,
      tdarrMinFreeBytes: 107_374_182_400,
      backupIntervalHours: 6,
    });
  });

  it("rejects unsafe operational control bounds", () => {
    const base = {
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.local:8989",
      SONARR_API_KEY_FILE: "/run/secrets/sonarr_api_key",
      RADARR_URL: "http://radarr.local:7878",
      RADARR_API_KEY_FILE: "/run/secrets/radarr_api_key",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
    };

    expect(() => parseConfig({ ...base, QUALITY_SCAN_RETENTION_COUNT: "1" })).toThrow(/QUALITY_SCAN_RETENTION_COUNT/i);
    expect(() => parseConfig({ ...base, TDARR_MIN_FREE_BYTES: "-1" })).toThrow(/TDARR_MIN_FREE_BYTES/i);
    expect(() => parseConfig({ ...base, BACKUP_INTERVAL_HOURS: "169" })).toThrow(/BACKUP_INTERVAL_HOURS/i);
  });

  it("accepts JSON-only multi-instance configuration without legacy connector settings", () => {
    const config = parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      SONARR_INSTANCES_JSON: JSON.stringify([
        { id: "primary", label: "Main Sonarr", url: "http://sonarr.test", apiKeyFile: "/run/secrets/sonarr" },
      ]),
      RADARR_INSTANCES_JSON: JSON.stringify([
        { id: "primary", label: "Main Radarr", url: "http://radarr.test", apiKeyFile: "/run/secrets/radarr" },
      ]),
    });

    expect(config.sonarrUrl).toBe("http://sonarr.test");
    expect(config.radarrApiKeyFile).toBe("/run/secrets/radarr");
    expect(config.sonarrInstances[0].id).toBe("primary");
  });

  it("rejects duplicate immutable instance IDs within one source", () => {
    expect(() => parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      SONARR_INSTANCES_JSON: JSON.stringify([
        { id: "primary", label: "One", url: "http://sonarr-one.test", apiKeyFile: "one" },
        { id: "primary", label: "Two", url: "http://sonarr-two.test", apiKeyFile: "two" },
      ]),
      RADARR_INSTANCES_JSON: JSON.stringify([
        { id: "primary", label: "Radarr", url: "http://radarr.test", apiKeyFile: "radarr" },
      ]),
    })).toThrow(/Duplicate Arr instance id: primary/);
  });

  it("requires a complete legacy connector pair when JSON is absent", () => {
    expect(() => parseConfig({
      PORT: "4010",
      SQLITE_PATH: "./data/dashboard.db",
      SONARR_URL: "http://sonarr.test",
      FULL_RESYNC_INTERVAL_MS: "1800000",
      FRONTEND_POLL_MS: "5000",
      RADARR_INSTANCES_JSON: JSON.stringify([
        { id: "primary", label: "Radarr", url: "http://radarr.test", apiKeyFile: "radarr" },
      ]),
    })).toThrow(/Sonarr requires either/i);
  });
});

describe("readSecretFile", () => {
  it("reads and trims mounted secret file contents", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "media-codec-dashboard-"));
    const secretPath = join(tempDir, "sonarr_api_key");

    try {
      writeFileSync(secretPath, "  secret-value  \n");

      expect(readSecretFile(secretPath)).toBe("secret-value");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("fails fast on empty or whitespace-only secret files", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "media-codec-dashboard-"));
    const secretPath = join(tempDir, "sonarr_api_key");

    try {
      writeFileSync(secretPath, "  \n\t  ");

      expect(() => readSecretFile(secretPath)).toThrowError(
        /Secret file is empty or whitespace-only/,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["a line break", "first-half\nsecond-half"], ["a Windows line break", "first-half\r\nsecond-half"], ["a tab", "first-half\tsecond-half"],
    ["UTF-16 text", "f\0i\0r\0s\0t\0"], ["a DEL character", "first\u007fhalf"], ["a line separator", "first\u2028half"],
  ])("rejects a secret with %s inside, naming the file and never the value", (_label, contents) => {
    const tempDir = mkdtempSync(join(tmpdir(), "media-codec-dashboard-"));
    const secretPath = join(tempDir, "sonarr_api_key");
    try {
      writeFileSync(secretPath, `${contents}\n`);
      let message = "";
      try { readSecretFile(secretPath); } catch (error) { message = (error as Error).message; }
      expect(message).toBe(`Secret file contains a line break or another control character: ${secretPath}`);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps spaces and accents inside a passphrase", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "media-codec-dashboard-"));
    const secretPath = join(tempDir, "app_access_token");
    try {
      writeFileSync(secretPath, "een léésbare wachtzin\r\n");
      expect(readSecretFile(secretPath)).toBe("een léésbare wachtzin");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
