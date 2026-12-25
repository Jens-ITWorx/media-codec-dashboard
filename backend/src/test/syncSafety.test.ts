import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository, type MediaRecordInput, type MediaSource } from "../repositories/mediaRepository";
import { createSyncStateRepository } from "../repositories/syncStateRepository";
import { createWebhookEventRepository } from "../repositories/webhookEventRepository";
import { createFullSyncService } from "../services/fullSyncService";
import { createWebhookSyncService } from "../services/webhookSyncService";
import { createPruneSourceRecords } from "../sourceRecordPruning";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const movie = (id: string, instanceId = "default"): MediaRecordInput => ({
  source: "radarr", instanceId, mediaType: "movie", title: `Film ${id}`, secondaryTitle: null, codecRaw: "h264", codecNormalized: "h264",
  status: "non-av1", resolution: "1080p", sizeBytes: 1_000, path: `/films/${instanceId}/${id}.mkv`, qualityProfile: null,
  externalMediaId: id, updatedAt: "2026-12-01T00:00:00.000Z", lastImportedAt: "2026-11-01T00:00:00.000Z",
});
const episode = (id: string, seriesId = "8"): MediaRecordInput => ({
  ...movie(id), source: "sonarr", mediaType: "episode", title: `Serie ${seriesId}`, secondaryTitle: `S01E${id}`,
  path: `/series/${seriesId}/${id}.mkv`, seriesExternalId: seriesId,
});

/** The real stores around both syncs; only Sonarr and Radarr are played: a list of titles, or an error. */
function harness() {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  cleanup.push(() => database.close());
  const media = createMediaRepository(database);
  const state = createSyncStateRepository(database);
  const events = createWebhookEventRepository(database);
  const answers: Record<MediaSource, MediaRecordInput[] | Error> = { sonarr: [], radarr: [] };
  const instances: Partial<Record<MediaSource, string[]>> = {};
  let during: (() => void) | null = null;
  const client = (source: MediaSource) => ({
    async listMedia() {
      during?.();
      const answer = answers[source];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    consumeSuccessfulInstances: () => instances[source] ?? ["default"],
  });
  let minute = 0;
  const now = () => new Date(Date.UTC(2026, 11, 20, 10, minute += 1)).toISOString();
  const deps = {
    sonarrClient: client("sonarr"), radarrClient: client("radarr"), mediaRepository: media,
    pruneSourceRecords: createPruneSourceRecords(database), syncStateRepository: state, now,
  };
  const full = createFullSyncService({ ...deps, webhookEventRepository: events });
  const webhooks = createWebhookSyncService({ ...deps, webhookEventRepository: events });
  return {
    database, answers, instances, full,
    radarr: (payload: unknown) => webhooks.handleRadarrWebhook(payload),
    sonarr: (payload: unknown) => webhooks.handleSonarrWebhook(payload),
    state: () => state.get()!,
    titles: (source: MediaSource) => media.listAll().filter((item) => item.source === source).map((item) => `${item.instanceId}/${item.externalMediaId}`).sort(),
    events,
    eventStates: () => database.prepare("SELECT source || ' ' || external_id || ' ' || status FROM webhook_events ORDER BY id").pluck().all(),
    lastEvent: () => database.prepare("SELECT status FROM webhook_events ORDER BY id DESC LIMIT 1").pluck().get(),
    whileReading: (callback: () => void) => { during = callback; },
  };
}

describe("an empty answer from Sonarr or Radarr", () => {
  it("keeps the stored titles, with what hangs on them, and says what to check", async () => {
    const { database, answers, full, state, titles } = harness();
    answers.sonarr = [episode("1"), episode("2")];
    answers.radarr = [movie("1"), movie("2")];
    await full.run();
    const kept = database.prepare("SELECT id FROM media_items WHERE source = 'sonarr' LIMIT 1").pluck().get();
    database.prepare("INSERT INTO media_decisions (media_id, disposition, updated_at) VALUES (?, 'deferred', '2026-12-02T00:00:00.000Z')").run(kept);

    answers.sonarr = [];
    answers.radarr = [movie("2")];
    const result = await full.run();

    expect(titles("sonarr")).toEqual(["default/1", "default/2"]);
    expect(database.prepare("SELECT COUNT(*) FROM media_decisions").pluck().get()).toBe(1);
    // The other source is pruned as always.
    expect(titles("radarr")).toEqual(["default/2"]);
    expect(result.warnings).toEqual([
      "Sonarr-sync onvolledig: [sonarr/default] Geen enkele titel ontvangen; 2 bekende titels zijn behouden. Controleer in Sonarr of de mediamap bereikbaar is en of de bestanden er nog staan.",
    ]);
    expect(state()).toMatchObject({ status: "error", lastError: result.warnings[0] });
  });

  it("is not a successful sync of that source", async () => {
    const { answers, full, state, titles } = harness();
    answers.radarr = [movie("1")];
    await full.run();
    const before = state().lastSuccessfulUpdateAt;
    answers.radarr = [];
    answers.sonarr = new Error("Sonarr niet bereikbaar");
    await expect(full.run()).rejects.toThrow("1 bekende titel is behouden");
    expect(titles("radarr")).toEqual(["default/1"]);
    expect(state().lastSuccessfulUpdateAt).toBe(before);
  });

  it("concerns one instance; the others are pruned", async () => {
    const { answers, instances, full, titles } = harness();
    instances.radarr = ["default", "4k"];
    answers.radarr = [movie("1"), movie("2"), movie("1", "4k"), movie("2", "4k")];
    await full.run();
    answers.radarr = [movie("2", "4k")];
    const { warnings } = await full.run();
    expect(titles("radarr")).toEqual(["4k/2", "default/1", "default/2"]);
    expect(warnings).toEqual([expect.stringContaining("[radarr/default] Geen enkele titel ontvangen; 2 bekende titels")]);
  });

  it("stays quiet when nothing is stored, and prunes again once titles come back", async () => {
    const { answers, full, state, titles } = harness();
    expect((await full.run()).warnings).toEqual([]);
    expect(state()).toMatchObject({ status: "idle", lastError: null });
    answers.radarr = [movie("1"), movie("2")];
    await full.run();
    answers.radarr = [];
    await full.run();
    answers.radarr = [movie("2")];
    expect((await full.run()).warnings).toEqual([]);
    expect(titles("radarr")).toEqual(["default/2"]);
  });

  it("does not empty the library through a webhook either", async () => {
    const { answers, full, radarr, sonarr, state, titles, lastEvent } = harness();
    answers.radarr = [movie("1"), movie("2")];
    answers.sonarr = [episode("1"), episode("2")];
    await full.run();
    answers.radarr = [];
    answers.sonarr = [];
    await expect(radarr({ eventType: "Download", movie: { id: 1 } })).rejects.toThrow("2 bekende titels zijn behouden");
    expect(lastEvent()).toBe("failed");
    expect(state()).toMatchObject({ status: "error", lastError: expect.stringContaining("Controleer in Radarr of de mediamap bereikbaar is") });
    // One deleted title does not explain that the other is gone too.
    await expect(radarr({ eventType: "MovieDelete", movie: { id: 1 } })).rejects.toThrow("2 bekende titels zijn behouden");
    await expect(sonarr({ eventType: "EpisodeFileDelete", series: { id: 8 }, episodes: [{ id: 1 }] })).rejects.toThrow("2 bekende titels zijn behouden");
    await expect(sonarr({ eventType: "SeriesDelete", series: { id: 9 } })).rejects.toThrow("2 bekende titels zijn behouden");
    expect(titles("radarr")).toEqual(["default/1", "default/2"]);
    expect(titles("sonarr")).toEqual(["default/1", "default/2"]);
  });

  it.each([
    ["the last movie", "radarr", { eventType: "MovieDelete", movie: { id: 1 } }, true],
    ["the last movie file", "radarr", { eventType: "MovieFileDelete", movie: { id: 1 }, deleteReason: "manual" }, true],
    ["a movie file that is gone from disk", "radarr", { eventType: "MovieFileDelete", movie: { id: 1 }, deleteReason: "missingFromDisk" }, false],
    ["the last series", "sonarr", { eventType: "SeriesDelete", series: { id: 8 } }, true],
    ["the last episode files", "sonarr", { eventType: "EpisodeFileDelete", series: { id: 8 }, episodes: [{ id: 1 }, { id: 2 }] }, true],
  ] as const)("after deleting %s", async (_name, source, payload, emptied) => {
    const setup = harness();
    setup.answers.radarr = [movie("1")];
    setup.answers.sonarr = [episode("1"), episode("2")];
    await setup.full.run();
    setup.answers[source] = [];
    const handled = setup[source](payload);
    if (emptied) await handled;
    else await expect(handled).rejects.toThrow("behouden");
    expect(setup.titles(source).length === 0).toBe(emptied);
    expect(setup.lastEvent()).toBe(emptied ? "processed" : "failed");
  });
});

describe("a sync error stays until its own source is read again", () => {
  it("keeps the error of a full sync through webhooks and tests, until a full sync succeeds", async () => {
    const { answers, full, radarr, sonarr, state } = harness();
    answers.radarr = [movie("1")];
    answers.sonarr = new Error("Sonarr niet bereikbaar");
    await full.run();
    const failed = state();
    const error = "Sonarr-sync mislukt: Sonarr niet bereikbaar";
    expect(failed).toMatchObject({ status: "error", lastError: error });

    for (const deliver of [
      () => radarr({ eventType: "Test" }),
      () => radarr({ eventType: "Download", movie: { id: 1 } }),
      () => sonarr({ eventType: "Test" }),
    ]) {
      await deliver();
      expect(state()).toMatchObject({ status: "error", lastError: error, lastSuccessfulUpdateAt: failed.lastSuccessfulUpdateAt, lastFullSyncAt: failed.lastFullSyncAt });
      expect(Date.parse(state().lastEventAt!)).toBeGreaterThan(Date.parse(failed.lastFullSyncAt!));
    }
    // Sonarr answers a webhook again: still only a full sync proves that everything was read.
    answers.sonarr = [episode("1")];
    await sonarr({ eventType: "Download", series: { id: 8 }, episodes: [{ id: 1 }] });
    expect(state()).toMatchObject({ status: "error", lastError: error });

    await full.run();
    expect(state()).toMatchObject({ status: "idle", lastError: null, lastSuccessfulUpdateAt: state().lastFullSyncAt });
  });

  it("keeps a standing error visible while a webhook or a full sync is being handled", async () => {
    const { answers, full, radarr, state, whileReading } = harness();
    answers.radarr = [movie("1")];
    answers.sonarr = new Error("Sonarr niet bereikbaar");
    await full.run();
    const seen: unknown[] = [];
    whileReading(() => { seen.push([state().status, state().lastError]); });
    await radarr({ eventType: "Download", movie: { id: 1 } });
    await full.run();
    expect(seen).toEqual(Array.from({ length: 3 }, () => ["running", "Sonarr-sync mislukt: Sonarr niet bereikbaar"]));
  });

  it("clears the error of a webhook with the next good webhook of the same source only", async () => {
    const { answers, full, radarr, sonarr, state } = harness();
    answers.radarr = [movie("1")];
    answers.sonarr = [episode("1")];
    await full.run();
    const good = state().lastSuccessfulUpdateAt;
    answers.radarr = new Error("Radarr niet bereikbaar | poort dicht");
    await expect(radarr({ eventType: "Download", movie: { id: 1 } })).rejects.toThrow();
    const error = "Radarr-webhook: Radarr niet bereikbaar | poort dicht";
    expect(state()).toMatchObject({ status: "error", lastError: error });

    await sonarr({ eventType: "Download", series: { id: 8 }, episodes: [{ id: 1 }] });
    await radarr({ eventType: "Test" });
    expect(state()).toMatchObject({ status: "error", lastError: error, lastSuccessfulUpdateAt: good });

    // Both sources fail, then recover one by one.
    answers.sonarr = new Error("Sonarr niet bereikbaar");
    await expect(sonarr({ eventType: "Download", series: { id: 8 }, episodes: [{ id: 1 }] })).rejects.toThrow();
    expect(state().lastError).toBe(`Sonarr-webhook: Sonarr niet bereikbaar | ${error}`);
    answers.radarr = [movie("1")];
    await radarr({ eventType: "Download", movie: { id: 1 } });
    expect(state()).toMatchObject({ status: "error", lastError: "Sonarr-webhook: Sonarr niet bereikbaar", lastSuccessfulUpdateAt: good });
    answers.sonarr = [episode("1")];
    await sonarr({ eventType: "Download", series: { id: 8 }, episodes: [{ id: 1 }] });
    expect(state()).toMatchObject({ status: "idle", lastError: null });
    expect(state().lastSuccessfulUpdateAt).not.toBe(good);
  });

  it("adds a webhook error to the error of the full sync and takes only its own away again", async () => {
    const { answers, full, radarr, state } = harness();
    answers.radarr = [movie("1")];
    answers.sonarr = new Error("Sonarr niet bereikbaar");
    await full.run();
    answers.radarr = new Error("Radarr niet bereikbaar");
    await expect(radarr({ eventType: "Download", movie: { id: 1 } })).rejects.toThrow();
    await expect(radarr({ eventType: "Download", movie: { id: 1 } })).rejects.toThrow();
    expect(state().lastError).toBe("Sonarr-sync mislukt: Sonarr niet bereikbaar | Radarr-webhook: Radarr niet bereikbaar");
    answers.radarr = [movie("1")];
    await radarr({ eventType: "Download", movie: { id: 1 } });
    expect(state()).toMatchObject({ status: "error", lastError: "Sonarr-sync mislukt: Sonarr niet bereikbaar" });
  });

  it("does not call a webhook test a library update", async () => {
    const { radarr, state } = harness();
    await radarr({ eventType: "Test" });
    expect(state()).toMatchObject({ status: "idle", lastError: null, lastSuccessfulUpdateAt: null, lastEventAt: expect.any(String) });
  });
});

describe("an event whose processing was cut off by a restart", () => {
  const waiting = (h: ReturnType<typeof harness>, source: MediaSource, externalId: string, receivedAt = "2026-12-02T20:33:06.492Z") =>
    h.events.record({ source, eventType: "Download", externalId, receivedAt, processedAt: null, status: "pending" });

  it("is finished by the next full sync that read its whole source", async () => {
    const h = harness();
    h.answers.sonarr = [episode("1")];
    h.answers.radarr = [movie("1")];
    waiting(h, "sonarr", "1");
    waiting(h, "radarr", "1");
    // Received after the sync began: the answer may be older than the event.
    waiting(h, "sonarr", "2", "2026-12-20T23:00:00.000Z");
    h.database.prepare("UPDATE webhook_events SET status = 'failed' WHERE external_id = '1' AND source = 'radarr'").run();
    await h.full.run();
    // A failed event keeps its own story.
    expect(h.eventStates()).toEqual(["sonarr 1 processed", "radarr 1 failed", "sonarr 2 pending"]);
    expect(h.database.prepare("SELECT processed_at FROM webhook_events WHERE id = 1").pluck().get()).toMatch(/^2026-12-20T10:/);
  });

  it("keeps waiting while its source did not answer, or answered with nothing", async () => {
    const h = harness();
    h.answers.sonarr = [episode("1")];
    h.answers.radarr = [movie("1")];
    await h.full.run();
    waiting(h, "sonarr", "1");
    waiting(h, "radarr", "1");
    h.answers.sonarr = new Error("Sonarr is down");
    h.answers.radarr = [];
    await h.full.run().catch(() => undefined);
    expect(h.eventStates()).toEqual(["sonarr 1 pending", "radarr 1 pending"]);
  });
});
