import { describe, expect, it, vi } from "vitest";

import {
  createCoalescingWorkQueue,
  createSyncCoordinator,
} from "../services/scheduler";

describe("coalescing work queue", () => {
  it("runs the current and latest pending work while dropping intermediate refreshes", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const coordinator = createSyncCoordinator();
    const queue = createCoalescingWorkQueue<string>({ coordinator, maxKeys: 2 });
    const events: string[] = [];

    expect(queue.enqueue("sonarr", async () => {
      events.push("first:start");
      await firstGate;
      events.push("first:end");
    })).toBe(true);

    await vi.waitFor(() => {
      expect(events).toEqual(["first:start"]);
    });

    expect(queue.enqueue("sonarr", () => {
      events.push("intermediate");
    })).toBe(true);
    expect(queue.enqueue("sonarr", () => {
      events.push("latest");
    })).toBe(true);

    releaseFirst?.();
    await coordinator.waitForIdle();

    expect(events).toEqual(["first:start", "first:end", "latest"]);
  });

  it("continues with the latest pending refresh after the current refresh fails", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const coordinator = createSyncCoordinator();
    const onError = vi.fn();
    const queue = createCoalescingWorkQueue<string>({ coordinator, onError });
    const latest = vi.fn();

    queue.enqueue("radarr", async () => {
      await firstGate;
      throw new Error("refresh failed");
    });
    await Promise.resolve();
    queue.enqueue("radarr", latest);

    releaseFirst?.();
    await coordinator.waitForIdle();

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      message: "refresh failed",
    }));
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it("gives already queued keys a turn before a coalesced continuation", async () => {
    let releaseSonarr: (() => void) | undefined;
    const sonarrGate = new Promise<void>((resolve) => {
      releaseSonarr = resolve;
    });
    const coordinator = createSyncCoordinator();
    const queue = createCoalescingWorkQueue<string>({ coordinator, maxKeys: 2 });
    const events: string[] = [];

    queue.enqueue("sonarr", async () => {
      events.push("sonarr:first");
      await sonarrGate;
    });
    await vi.waitFor(() => {
      expect(events).toEqual(["sonarr:first"]);
    });

    queue.enqueue("radarr", () => {
      events.push("radarr");
    });
    queue.enqueue("sonarr", () => {
      events.push("sonarr:latest");
    });

    releaseSonarr?.();
    await coordinator.waitForIdle();

    expect(events).toEqual(["sonarr:first", "radarr", "sonarr:latest"]);
  });

  it("drains the final already accepted refresh after intake is stopped", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const coordinator = createSyncCoordinator();
    const queue = createCoalescingWorkQueue<string>({ coordinator });
    const events: string[] = [];

    queue.enqueue("sonarr", async () => {
      events.push("first");
      await firstGate;
    });
    await vi.waitFor(() => {
      expect(events).toEqual(["first"]);
    });
    queue.enqueue("sonarr", () => {
      events.push("final");
    });

    queue.stopAccepting();
    coordinator.stopAccepting();
    releaseFirst?.();
    await coordinator.waitForIdle();

    expect(events).toEqual(["first", "final"]);
  });

  it("bounds active keys and rejects new work once stopped", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const coordinator = createSyncCoordinator();
    const queue = createCoalescingWorkQueue<string>({ coordinator, maxKeys: 1 });

    expect(queue.enqueue("sonarr", () => gate)).toBe(true);
    expect(queue.enqueue("radarr", vi.fn())).toBe(false);

    queue.stopAccepting();
    expect(queue.enqueue("sonarr", vi.fn())).toBe(false);

    release?.();
    await coordinator.waitForIdle();
  });
});

describe("sync coordinator shutdown", () => {
  it("drains accepted work and rejects work submitted after shutdown starts", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const coordinator = createSyncCoordinator();
    const accepted = coordinator.runExclusive(() => gate);

    coordinator.stopAccepting();

    await expect(coordinator.runExclusive(vi.fn())).rejects.toThrow(
      "Sync coordinator is shutting down",
    );

    let drained = false;
    void coordinator.waitForIdle().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    release?.();
    await accepted;
    await coordinator.waitForIdle();
    expect(drained).toBe(true);
  });
});
