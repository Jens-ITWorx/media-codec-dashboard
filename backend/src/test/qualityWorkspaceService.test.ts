import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createMediaRepository } from "../repositories/mediaRepository";
import { CONTROL_RUN_INTERVAL_MS, createQualityWorkspaceService, REPORTER_REFRESH_COALESCE_MS, SETTLE_WAIT_LIMIT_MS } from "../services/qualityWorkspaceService";
import { INCREMENTAL_PATH_LIMIT } from "../services/qualityWorkspaceProjection";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

describe("quality workspace read model", () => {
  it("keeps read-only projection temp pages off the bounded container tmpfs", () => {
    const source = readFileSync(join(process.cwd(), "src", "services", "qualityWorkspaceService.ts"), "utf8");
    expect(source).toContain('database.pragma("temp_store = MEMORY")');
  });

  it("serves the last complete snapshot while a worker refreshes changed data", async () => {
    const root = mkdtempSync(join(tmpdir(), "media-fidelity-workspace-"));
    const database = createDatabaseConnection(join(root, "dashboard.db"));
    runMigrations(database);
    const repository = createQualityControlRepository(database);
    const mediaRepository = createMediaRepository(database);
    // The full run in the isolated task; per-path updates have their own tests below.
    const service = createQualityWorkspaceService(database, repository, () => mediaRepository.getRevision(), { incremental: false });
    cleanup.push(async () => {
      await service.close();
      database.close();
      rmSync(root, { recursive: true, force: true });
    });

    service.getWorkspace();
    await vi.waitFor(() => {
      expect(service.getWorkspace().cache.refreshedAt).not.toBeNull();
    }, { timeout: 8_000 });
    expect(service.getWorkspace().summary.total).toBe(0);

    database.prepare(`
      INSERT INTO media_items (
        source, media_type, title, codec_normalized, status, path, external_media_id, updated_at
      ) VALUES ('radarr', 'movie', 'Worker refresh', 'h264', 'non-av1', '/movies/worker.mkv', 'worker', '2026-08-28T10:00:00.000Z')
    `).run();

    const stale = service.getWorkspace();
    expect(stale.cache.stale).toBe(true);
    expect(stale.summary.total).toBe(0);

    const current = await service.getCurrentWorkspace();
    expect(current.cache.projectionStale).toBe(false);
    expect(current.cache.evidenceStale).toBe(true);
    expect(current.summary.total).toBe(1);

    await vi.waitFor(() => {
      const refreshed = service.getWorkspace();
      expect(refreshed.cache.projectionStale).toBe(false);
      expect(refreshed.cache.evidenceStale).toBe(true);
      expect(refreshed.cache.stale).toBe(true);
      expect(refreshed.summary.total).toBe(1);
    }, { timeout: 8_000 });

    database.prepare(`
      INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at)
      VALUES ('old-test-audit', '2020-01-01T00:00:00Z', 'test', '2020-01-01T00:01:00Z', 1, '2020-01-01T00:01:00Z')
    `).run();
    repository.invalidateWorkflowCache();
    service.refresh();
    await vi.waitFor(() => {
      const withReport = service.getWorkspace();
      expect(withReport.summary.evidenceAgeSeconds).toBeGreaterThan(6 * 3600);
      expect(withReport.cache).toMatchObject({ stale: false, projectionStale: false, evidenceStale: false });
      expect(withReport.ready).toEqual([]);
    }, { timeout: 8_000 });
  }, 15_000);

  it("keeps an exhausted refresh budget stale and releases waiting reads on shutdown", async () => {
    const root = mkdtempSync(join(tmpdir(), "media-fidelity-workspace-"));
    const database = createDatabaseConnection(join(root, "dashboard.db"));
    runMigrations(database);
    const repository = createQualityControlRepository(database);
    const service = createQualityWorkspaceService(database, repository);
    cleanup.push(async () => {
      await service.close();
      database.close();
      rmSync(root, { recursive: true, force: true });
    });
    const current = await service.getCurrentWorkspace(0);
    expect(current.cache.projectionStale).toBe(true);
    expect(current.cache.stale).toBe(true);
    const pending = service.getCurrentWorkspace();
    await service.close();
    expect((await pending).cache.stale).toBe(true);
  });

  it("coalesces reporter refresh requests into one rebuild per window", async () => {
    vi.useFakeTimers();
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    const repository = createQualityControlRepository(database);
    const service = createQualityWorkspaceService(database, repository);
    cleanup.push(async () => {
      vi.useRealTimers();
      await service.close();
      database.close();
    });
    const rebuild = vi.spyOn(repository, "getWorkspace");

    for (let index = 0; index < 5; index += 1) service.requestRefresh();
    await vi.advanceTimersByTimeAsync(REPORTER_REFRESH_COALESCE_MS - 1);
    expect(rebuild).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(rebuild).toHaveBeenCalledTimes(1);
    service.requestRefresh();
    await vi.advanceTimersByTimeAsync(REPORTER_REFRESH_COALESCE_MS);
    expect(rebuild).toHaveBeenCalledTimes(2);

    // Nothing runs after shutdown.
    service.requestRefresh();
    await service.close();
    await vi.advanceTimersByTimeAsync(REPORTER_REFRESH_COALESCE_MS);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it("does not persist a rebuilt workspace whose content did not change", async () => {
    const root = mkdtempSync(join(tmpdir(), "media-fidelity-workspace-"));
    const database = createDatabaseConnection(join(root, "dashboard.db"));
    runMigrations(database);
    const repository = createQualityControlRepository(database);
    const service = createQualityWorkspaceService(database, repository);
    cleanup.push(async () => {
      await service.close();
      database.close();
      rmSync(root, { recursive: true, force: true });
    });
    const persisted = () => database.prepare("SELECT updated_at AS updatedAt, payload_json AS payload FROM quality_workspace_cache WHERE id = 1").get() as { updatedAt: string; payload: string } | undefined;
    await vi.waitFor(() => { expect(persisted()).toBeDefined(); }, { timeout: 8_000 });
    const first = persisted()!;
    expect(JSON.parse(first.payload)).toMatchObject({ generatedAt: expect.any(String), summary: { total: 0 } });

    const refreshedBefore = service.getWorkspace().cache.refreshedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    service.refresh();
    await vi.waitFor(() => { expect(service.getWorkspace().cache.refreshedAt).not.toBe(refreshedBefore); }, { timeout: 8_000 });
    expect(persisted()).toEqual(first);

    database.prepare(`
      INSERT INTO media_items (
        source, media_type, title, codec_normalized, status, path, external_media_id, updated_at
      ) VALUES ('radarr', 'movie', 'Changed', 'h264', 'non-av1', '/movies/changed.mkv', 'changed', '2026-08-28T10:00:00.000Z')
    `).run();
    repository.invalidateWorkflowCache();
    service.refresh();
    await vi.waitFor(() => { expect(persisted()?.updatedAt).not.toBe(first.updatedAt); }, { timeout: 8_000 });
    expect(JSON.parse(persisted()!.payload).summary.total).toBe(1);
  }, 20_000);
});

describe("the per-path projection of a file-backed workspace", () => {
  async function projectedService() {
    const root = mkdtempSync(join(tmpdir(), "media-fidelity-workspace-"));
    const database = createDatabaseConnection(join(root, "dashboard.db"));
    runMigrations(database);
    const repository = createQualityControlRepository(database);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fullRuns = vi.spyOn(repository, "getWorkspaceProjection");
    const service = createQualityWorkspaceService(database, repository);
    cleanup.push(async () => {
      vi.useRealTimers();
      log.mockRestore();
      warn.mockRestore();
      await service.close();
      database.close();
      rmSync(root, { recursive: true, force: true });
    });
    // The first full run gives the projection its per-path state.
    await new Promise((resolve) => setImmediate(resolve));
    await service.whenRefreshed();
    const insert = (path: string, id: string) => {
      database.prepare(`INSERT INTO media_items (source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
        VALUES ('radarr', 'movie', 'Alpha', 'h264', 'non-av1', ?, ?, '2026-12-22T10:00:00.000Z')`).run(path, id);
      repository.invalidateWorkflowCache();
    };
    const controlLines = () => log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith("Quality workspace control"));
    return { database, repository, service, insert, fullRuns, controlLines, warn };
  }

  it("serves a write at once from the paths it touched, without a full run", async () => {
    const { service, insert, fullRuns, warn } = await projectedService();
    expect(fullRuns).toHaveBeenCalledTimes(1);
    insert("/Movies/Alpha.mkv", "1");
    const workspace = service.getWorkspace();
    expect(workspace.summary.total).toBe(1);
    expect(workspace.cache.projectionStale).toBe(false);
    expect(service.refreshInFlight()).toBeNull();
    insert("/Movies/Beta.mkv", "2");
    service.refresh();
    expect(service.getWorkspace().summary.total).toBe(2);
    expect(fullRuns).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("checks the per-path state with a full run every control interval", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { service, insert, fullRuns, controlLines } = await projectedService();
    insert("/Movies/Alpha.mkv", "1");
    expect(service.getWorkspace().summary.total).toBe(1);
    vi.advanceTimersByTime(CONTROL_RUN_INTERVAL_MS);
    await service.whenRefreshed();
    expect(fullRuns).toHaveBeenCalledTimes(2);
    expect(controlLines().at(-1)).toMatch(/^Quality workspace control: match, 1 entries compared, .*1 incremental updates since the last full run \(1 paths/);
    insert("/Movies/Beta.mkv", "2");
    expect(service.getWorkspace().summary.total).toBe(2);
    expect(fullRuns).toHaveBeenCalledTimes(2);
  });

  it("leaves a new scan and a large batch to a full run", async () => {
    const { database, service, insert, fullRuns } = await projectedService();
    database.prepare(`INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at)
      VALUES ('scan', '2026-12-22T10:00:00Z', 'test', '2026-12-22T10:01:00Z', 0, '2026-12-22T10:01:00Z')`).run();
    service.refresh();
    await service.whenRefreshed();
    expect(fullRuns).toHaveBeenCalledTimes(2);
    for (let index = 0; index <= INCREMENTAL_PATH_LIMIT; index += 1) insert(`/Bulk/${index}.mkv`, `bulk-${index}`);
    service.getWorkspace();
    await service.whenRefreshed();
    expect(fullRuns).toHaveBeenCalledTimes(3);
    expect(service.getWorkspace().summary.total).toBe(INCREMENTAL_PATH_LIMIT + 1);
    insert("/Movies/Alpha.mkv", "1");
    expect(service.getWorkspace().summary.total).toBe(INCREMENTAL_PATH_LIMIT + 2);
    expect(fullRuns).toHaveBeenCalledTimes(3);
  });
});

describe("waiting for the workspace to settle", () => {
  async function fileService() {
    const root = mkdtempSync(join(tmpdir(), "media-fidelity-workspace-"));
    const database = createDatabaseConnection(join(root, "dashboard.db"));
    runMigrations(database);
    const repository = createQualityControlRepository(database);
    // These tests count full rebuilds through getWorkspace; the per-path projection has its own tests.
    const service = createQualityWorkspaceService(database, repository, undefined, { incremental: false });
    cleanup.push(async () => {
      vi.useRealTimers();
      await service.close();
      database.close();
      rmSync(root, { recursive: true, force: true });
    });
    return { repository, service };
  }

  it("waits for the follow-up run a refresh scheduled, not only for the refresh itself", async () => {
    const { repository, service } = await fileService();
    await service.whenRefreshed();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(service.refreshInFlight()).toBeNull();
    const original = repository.getWorkspace.bind(repository);
    let rebuilds = 0;
    // The workflow moves during the first rebuild, so that refresh schedules a follow-up run.
    vi.spyOn(repository, "getWorkspace").mockImplementation(() => {
      rebuilds += 1;
      if (rebuilds === 1) repository.invalidateWorkflowCache();
      return original();
    });

    service.refresh();
    const settled = service.refreshInFlight();
    expect(settled).not.toBeNull();
    await settled;
    expect(rebuilds).toBe(2);
    expect(service.refreshInFlight()).toBeNull();
    expect(service.getWorkspace().cache.projectionStale).toBe(false);
  });

  it("stops waiting after the limit while the workspace keeps rebuilding", async () => {
    const { repository, service } = await fileService();
    await service.whenRefreshed();
    await new Promise((resolve) => setTimeout(resolve, 400));
    vi.useFakeTimers();
    const original = repository.getWorkspace.bind(repository);
    vi.spyOn(repository, "getWorkspace").mockImplementation(() => {
      repository.invalidateWorkflowCache();
      return original();
    });
    service.refresh();
    let done = false;
    void service.refreshInFlight()!.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(SETTLE_WAIT_LIMIT_MS - 1_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toBe(true);
    await service.close();
  });

  it("releases a waiting reader on shutdown", async () => {
    const { service } = await fileService();
    service.refresh();
    const settled = service.refreshInFlight() ?? Promise.resolve();
    await service.close();
    await expect(settled).resolves.toBeUndefined();
  });
});
