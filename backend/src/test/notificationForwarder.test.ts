import { describe, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createNotificationForwarder } from "../services/notificationForwarder";

const event = { kind: "tdarr-unreachable", severity: "critical" as const, title: "Tdarr is niet bereikbaar", message: "Drie controles na elkaar mislukt.", createdAt: "2026-10-22T12:00:00Z" };

describe("external notification forwarder", () => {
  it("posts ntfy-compatible text with the token as bearer and never forwards info by default", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    const forwarder = createNotificationForwarder({ url: "https://ntfy.example/private-topic", token: "secret-token", fetchImpl });
    forwarder.forward({ ...event, severity: "info" });
    forwarder.forward(event);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const [target, init] = fetchImpl.mock.calls[0]!;
    expect(String(target)).toBe("https://ntfy.example/private-topic");
    const headers = init!.headers as Record<string, string>;
    expect(headers).toMatchObject({ authorization: "Bearer secret-token", priority: "urgent", "x-media-codec-kind": "tdarr-unreachable" });
    expect(headers.title).toBe("Media Codec Dashboard: Tdarr is niet bereikbaar");
    expect(init!.body).toBe("Tdarr is niet bereikbaar\nDrie controles na elkaar mislukt.");
    expect(init!.redirect).toBe("error");
  });

  it("reports a failing receiver without the secret path or token and without throwing", async () => {
    const onError = vi.fn();
    const forwarder = createNotificationForwarder({ url: "https://ntfy.example/private-topic", token: "secret-token", onError,
      fetchImpl: vi.fn<typeof fetch>(async () => new Response("nope", { status: 500 })) });
    expect(() => forwarder.forward(event)).not.toThrow();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    const message = onError.mock.calls[0]![0] as string;
    expect(message).toBe("External notification to ntfy.example failed (tdarr-unreachable): HTTP 500");
    expect(message).not.toContain("private-topic");
    expect(message).not.toContain("secret-token");
  });

  it("forwards only notifications that were actually stored, not unacknowledged duplicates", () => {
    const db = createDatabaseConnection(":memory:");
    runMigrations(db);
    const onNotificationAdded = vi.fn();
    const repository = createOperationsRepository(db, { onNotificationAdded });
    expect(repository.addNotification(event)).toBe(true);
    expect(repository.addNotification({ ...event, createdAt: "2026-10-22T12:00:30Z" })).toBe(false);
    expect(onNotificationAdded).toHaveBeenCalledTimes(1);
    expect(onNotificationAdded).toHaveBeenCalledWith(event);
    db.close();
  });

  it("rejects a non-http URL at startup and keeps header values Latin-1 safe", async () => {
    expect(() => createNotificationForwarder({ url: "file:///etc/passwd" })).toThrow(/http or https/);
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    createNotificationForwarder({ url: "http://ntfy.local/topic", minSeverity: "info", fetchImpl }).forward({ ...event, severity: "info", title: "Synchronisatie geëindigd — één fout" });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    expect((fetchImpl.mock.calls[0]![1]!.headers as Record<string, string>).title).toBe("Media Codec Dashboard: Synchronisatie geeindigd  een fout");
  });
});
