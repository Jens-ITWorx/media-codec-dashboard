import { createApp } from "./app";
import { createFullSyncService } from "./services/fullSyncService";

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
export const MINIMUM_SECRET_CHARACTERS = 32;

export function assertStrongSecret(label: string, value: string | null, minimum = MINIMUM_SECRET_CHARACTERS): void {
  if (value !== null && value.length < minimum) {
    throw new Error(`${label} must contain at least ${minimum} characters`);
  }
}

export function assertProductionIntegrationTransport(label: string, value: string | null, protocols: string[]): void {
  if (!value) return;
  const protocol = new URL(value).protocol;
  if (!protocols.includes(protocol)) {
    throw new Error(`Production requires ${label} to use ${protocols.join(" or ")}`);
  }
}

export type RuntimeHealthState = {
  status: "degraded" | "error" | "ready" | "starting";
  lastSyncAt: string | null;
  lastError: string | null;
  warnings: string[];
};

export type HttpServer = ReturnType<ReturnType<typeof createApp>["listen"]>;

export function beginHttpShutdown(server: HttpServer | null): Promise<void> {
  if (!server?.listening) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

export function waitWithinDeadline(work: Promise<void>, timeoutMs: number): Promise<boolean> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    return Promise.reject(new Error("Shutdown timeout must be a non-negative finite number"));
  }

  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    }, timeoutMs);

    work.then(
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      },
      (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      },
    );
  });
}

export function logBackgroundError(prefix: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "Onbekende syncfout";
  console.error(`${prefix}: ${message}`);
}

export function applySyncResultToHealth(
  health: RuntimeHealthState,
  result: Awaited<ReturnType<ReturnType<typeof createFullSyncService>["run"]>>,
): void {
  health.lastSyncAt = result.fetchedAt;
  health.warnings = result.warnings;
  health.lastError = result.warnings.length > 0 ? result.warnings.join(" | ") : null;
  health.status = result.warnings.length > 0 ? "degraded" : "ready";
}

export function applySyncErrorToHealth(health: RuntimeHealthState, error: unknown): string {
  const message = error instanceof Error ? error.message : "Onbekende fout bij de volledige sync";

  health.lastError = message;
  health.warnings = [message];
  health.status = "error";

  return message;
}

export function toProcessingDurationMs(receivedAt: string, processedAt: string | null): number | null {
  if (!processedAt) {
    return null;
  }

  const received = Date.parse(receivedAt);
  const processed = Date.parse(processedAt);

  if (Number.isNaN(received) || Number.isNaN(processed) || processed < received) {
    return null;
  }

  return processed - received;
}
