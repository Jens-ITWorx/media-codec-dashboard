import type { RequestHandler } from "express";
import { gzipSync } from "node:zlib";

/** Below this size gzip saves too little to be worth the CPU and the header. */
const MIN_BYTES = 1024;

/** True when the request accepts gzip (an explicit q=0 refuses it). */
export function acceptsGzip(header: string | undefined): boolean {
  return acceptsEncoding(header, "gzip");
}

/** True when Accept-Encoding allows this coding, by name or by `*` (an explicit q=0 refuses it). */
export function acceptsEncoding(header: string | undefined, coding: "gzip" | "br"): boolean {
  if (!header) return false;
  return header.split(",").some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (name !== coding && name !== "*") return false;
    const q = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
    return q === undefined || Number(q.slice(2)) > 0;
  });
}

/**
 * Gzips JSON API responses of 1 KB or more for clients that accept it. The dashboard polls several of them every 5 to
 * 60 seconds (the Tdarr overview alone is about 130 KB), and JSON shrinks by roughly a factor of eight.
 * Mount it on /api. It leaves /api/auth and /api/webhooks alone: a body that carries a session or CSRF secret is never
 * compressed (BREACH), and webhook replies are tiny.
 */
export function createJsonCompressionMiddleware(): RequestHandler {
  return (req, res, next) => {
    if (/^\/(auth|webhooks)(\/|$)/.test(req.path) || !acceptsGzip(req.header("accept-encoding"))) {
      next();
      return;
    }
    const send = res.send.bind(res);
    res.send = (body?: unknown) => {
      const type = String(res.getHeader("Content-Type") ?? "");
      const raw = typeof body === "string" ? Buffer.from(body) : Buffer.isBuffer(body) ? body : null;
      if (raw === null || raw.length < MIN_BYTES || !type.includes("application/json")
        || res.getHeader("Content-Encoding") !== undefined || res.statusCode === 204 || res.statusCode === 304) {
        return send(body);
      }
      res.vary("Accept-Encoding");
      res.setHeader("Content-Encoding", "gzip");
      res.removeHeader("Content-Length");
      return send(gzipSync(raw, { level: 6 }));
    };
    next();
  };
}
