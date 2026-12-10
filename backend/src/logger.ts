import type { RequestHandler } from "express";

type LogLevel = "error" | "info" | "warn";
type LogFields = Record<string, boolean | number | string | null | undefined>;

export type StructuredLogger = {
  write: (level: LogLevel, event: string, fields?: LogFields) => void;
};

export function createStructuredLogger(options: {
  enabled?: boolean;
  now?: () => Date;
  sink?: (level: LogLevel, line: string) => void;
} = {}): StructuredLogger {
  const enabled = options.enabled ?? process.env.NODE_ENV !== "test";
  const now = options.now ?? (() => new Date());
  const sink = options.sink ?? ((level: LogLevel, line: string) => {
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.info(line);
  });

  return {
    write(level, event, fields = {}) {
      if (!enabled) return;
      const cleanFields = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      sink(level, JSON.stringify({ timestamp: now().toISOString(), level, event, ...cleanFields }));
    },
  };
}

export function createRequestLoggingMiddleware(options: {
  logger: StructuredLogger;
  nowMs?: () => number;
}): RequestHandler {
  const nowMs = options.nowMs ?? Date.now;
  return (req, res, next) => {
    const startedAt = nowMs();
    res.once("finish", () => {
      if (res.statusCode < 400 && ["/api/health", "/api/health/live", "/api/health/ready"].includes(req.path)) return;
      const responseRequestId = res.getHeader("X-Request-Id");
      // A 503 from the readiness probe is the expected answer while the
      // runtime starts, not a failure; it stays a 503 but is logged as a warning.
      const notReady = res.statusCode === 503 && req.path === "/api/health/ready";
      const level = notReady ? "warn" : res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
      options.logger.write(level, "http.request.completed", {
        requestId: typeof responseRequestId === "string" ? responseRequestId : null,
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        durationMs: Math.max(0, Math.round((nowMs() - startedAt) * 10) / 10),
      });
    });
    next();
  };
}
