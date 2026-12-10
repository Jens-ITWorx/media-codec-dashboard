import { describe, expect, it, vi } from "vitest";

import { createSyncCoordinator } from "../services/scheduler";
import {
  createWebhookSyncDispatcher,
  createWebhookSyncService,
} from "../services/webhookSyncService";

type WebhookSyncService = ReturnType<typeof createWebhookSyncService>;

describe("webhook sync dispatcher", () => {
  it("coalesces a natural source burst without losing the latest refresh", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const payloads: unknown[] = [];
    const handleSonarrWebhook = vi.fn(async (payload: unknown) => {
      payloads.push(payload);

      if (payloads.length === 1) {
        await firstGate;
      }
    });
    const service = {
      handleRadarrWebhook: vi.fn(),
      handleSonarrWebhook,
    } as unknown as WebhookSyncService;
    const coordinator = createSyncCoordinator();
    const dispatcher = createWebhookSyncDispatcher({ coordinator, service });
    const first = { eventType: "Download", episodes: [{ id: 1 }] };
    const intermediate = { eventType: "Rename", episodes: [{ id: 2 }] };
    const latest = { eventType: "Delete", episodes: [{ id: 3 }] };

    expect(dispatcher.dispatch("sonarr", first)).toBe(true);
    await vi.waitFor(() => {
      expect(handleSonarrWebhook).toHaveBeenCalledTimes(1);
    });
    expect(dispatcher.dispatch("sonarr", intermediate)).toBe(true);
    expect(dispatcher.dispatch("sonarr", latest)).toBe(true);

    releaseFirst?.();
    await coordinator.waitForIdle();

    expect(payloads).toEqual([first, latest]);
  });

  it("keeps Test events as separate audit operations", async () => {
    const handleRadarrWebhook = vi.fn().mockResolvedValue(undefined);
    const service = {
      handleRadarrWebhook,
      handleSonarrWebhook: vi.fn(),
    } as unknown as WebhookSyncService;
    const coordinator = createSyncCoordinator();
    const dispatcher = createWebhookSyncDispatcher({ coordinator, service });

    dispatcher.dispatch("radarr", { eventType: "Test", marker: 1 });
    dispatcher.dispatch("radarr", { eventType: "Test", marker: 2 });
    await coordinator.waitForIdle();

    expect(handleRadarrWebhook).toHaveBeenCalledTimes(2);
    expect(handleRadarrWebhook).toHaveBeenNthCalledWith(1, {
      eventType: "Test",
      marker: 1,
    });
    expect(handleRadarrWebhook).toHaveBeenNthCalledWith(2, {
      eventType: "Test",
      marker: 2,
    });
  });

  it("bounds queued and running Test events without coalescing accepted events", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const handledMarkers: number[] = [];
    const handleRadarrWebhook = vi.fn(async (payload: unknown) => {
      const marker = (payload as { marker: number }).marker;
      handledMarkers.push(marker);

      if (marker === 1) {
        await firstGate;
      }
    });
    const service = {
      handleRadarrWebhook,
      handleSonarrWebhook: vi.fn(),
    } as unknown as WebhookSyncService;
    const coordinator = createSyncCoordinator();
    const dispatcher = createWebhookSyncDispatcher({
      coordinator,
      maxPendingTestEvents: 2,
      service,
    });

    expect(dispatcher.dispatch("radarr", { eventType: "Test", marker: 1 })).toBe(true);
    await vi.waitFor(() => {
      expect(handledMarkers).toEqual([1]);
    });
    expect(dispatcher.dispatch("radarr", { eventType: "Test", marker: 2 })).toBe(true);
    expect(dispatcher.dispatch("radarr", { eventType: "Test", marker: 3 })).toBe(false);

    releaseFirst?.();
    await coordinator.waitForIdle();

    expect(handledMarkers).toEqual([1, 2]);
    expect(dispatcher.dispatch("radarr", { eventType: "Test", marker: 4 })).toBe(true);
    await coordinator.waitForIdle();
    expect(handledMarkers).toEqual([1, 2, 4]);
  });

  it("rejects natural and Test events after the dispatcher is stopped", async () => {
    const handleRadarrWebhook = vi.fn().mockResolvedValue(undefined);
    const service = {
      handleRadarrWebhook,
      handleSonarrWebhook: vi.fn(),
    } as unknown as WebhookSyncService;
    const coordinator = createSyncCoordinator();
    const dispatcher = createWebhookSyncDispatcher({ coordinator, service });

    dispatcher.stopAccepting();

    expect(dispatcher.dispatch("radarr", {
      eventType: "Download",
      movie: { id: 1 },
    })).toBe(false);
    expect(dispatcher.dispatch("radarr", { eventType: "Test" })).toBe(false);
    await coordinator.waitForIdle();
    expect(handleRadarrWebhook).not.toHaveBeenCalled();
  });
});
