import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

import { Router, type Request, type RequestHandler, type Response } from "express";

// Durable sessions store only a hash of the cookie value and the access-token
// fingerprint the session was issued under; the CSRF token is derived, never stored.
// expiresAt slides with activity; absoluteExpiresAt is the hard cap set at login.
// idleTtlMs is set for a remembered device; without it the default idle TTL applies.
export type StoredSession = { expiresAt: number; tokenFingerprint: string; absoluteExpiresAt?: number; idleTtlMs?: number };
export type SessionStore = {
  get: (idHash: string) => StoredSession | null;
  set: (idHash: string, session: StoredSession) => void;
  delete: (idHash: string) => void;
  deleteAll: () => void;
  deleteExpired: (now: number) => void;
  count: () => number;
};

export function createMemorySessionStore(): SessionStore {
  const sessions = new Map<string, StoredSession>();
  return {
    get: (idHash) => sessions.get(idHash) ?? null,
    set: (idHash, session) => { sessions.set(idHash, session); },
    delete: (idHash) => { sessions.delete(idHash); },
    deleteAll: () => { sessions.clear(); },
    deleteExpired: (now) => { for (const [id, session] of sessions) if (session.expiresAt <= now) sessions.delete(id); },
    count: () => sessions.size,
  };
}

export type SecurityOptions = {
  appAccessToken?: string | null;
  loginRateLimitPerMinute?: number;
  secureCookies?: boolean;
  sessionStore?: SessionStore;
  sessionTtlMs?: number;
  sessionMaxLifetimeMs?: number;
  /** Idle TTL and hard cap of a sign-in with "dit apparaat onthouden"; a TTL of 0 turns remembering off. */
  rememberedSessionTtlMs?: number;
  rememberedSessionMaxLifetimeMs?: number;
  trustedProxyHops?: number;
  webhookRateLimitPerMinute?: number;
  webhookSharedSecret?: string | null;
  webhookSignatureMaxAgeMs?: number;
};

const SESSION_COOKIE = "media_codec_session";
const MAX_ACTIVE_SESSIONS = 10_000;

type WebhookBucket = {
  count: number;
  windowStartedAt: number;
};

const WEBHOOK_RAW_BODY = Symbol("media-codec-dashboard.webhook-raw-body");
const WEBHOOK_TIMESTAMP_HEADER = "x-media-codec-webhook-timestamp";
const WEBHOOK_NONCE_HEADER = "x-media-codec-webhook-nonce";
const WEBHOOK_SIGNATURE_HEADER = "x-media-codec-webhook-signature";

export function attachWebhookRawBody(request: object, body: Buffer): void {
  Reflect.set(request, WEBHOOK_RAW_BODY, Buffer.from(body));
}

function getWebhookRawBody(request: Request): Buffer | null {
  const value = Reflect.get(request, WEBHOOK_RAW_BODY) as unknown;
  return Buffer.isBuffer(value) ? value : null;
}

export function createWebhookSignature(input: {
  secret: string;
  timestamp: string;
  nonce: string;
  method: string;
  path: string;
  body: string | Buffer;
}): string {
  const body = Buffer.isBuffer(input.body) ? input.body : Buffer.from(input.body, "utf8");
  const prefix = `${input.timestamp}\n${input.nonce}\n${input.method.toUpperCase()}\n${input.path}\n`;
  return `sha256=${createHmac("sha256", input.secret).update(prefix).update(body).digest("hex")}`;
}

function safeCompare(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

function getBearerToken(request: Request): string | null {
  const authorization = request.header("authorization") ?? "";

  if (!authorization.toLowerCase().startsWith("bearer ")) {
    return null;
  }

  return authorization.slice("bearer ".length).trim();
}

function getCookie(request: Request, name: string): string | null {
  const cookieHeader = request.header("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const [key, ...valueParts] = part.trim().split("=");
    if (key !== name) continue;
    // A value that cannot be decoded is not one of ours: absent, not a failed request.
    try { return decodeURIComponent(valueParts.join("=")); } catch { return null; }
  }
  return null;
}

function createOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function createSessionSecurity(options: SecurityOptions = {}) {
  const accessToken = options.appAccessToken?.trim() ?? "";
  const ttlMs = options.sessionTtlMs ?? 8 * 60 * 60 * 1000;
  const maxLifetimeMs = Math.max(ttlMs, options.sessionMaxLifetimeMs ?? 7 * 24 * 60 * 60 * 1000);
  const rememberedTtlMs = options.rememberedSessionTtlMs ?? 30 * 24 * 60 * 60 * 1000;
  const rememberedMaxLifetimeMs = Math.max(rememberedTtlMs, options.rememberedSessionMaxLifetimeMs ?? 90 * 24 * 60 * 60 * 1000);
  // Renew at most once a minute per session so activity does not write on every request.
  const renewAfter = (idleMs: number) => Math.min(60_000, Math.floor(idleMs / 2));
  const loginLimit = options.loginRateLimitPerMinute ?? 10;
  const loginBuckets = new Map<string, WebhookBucket>();
  const sessions = options.sessionStore ?? createMemorySessionStore();
  const loginWindowMs = 60_000;
  let lastLoginCleanupAt = 0;
  const cookieHeader = (id: string, maxAgeMs: number) =>
    `${SESSION_COOKIE}=${encodeURIComponent(id)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${Math.max(1, Math.ceil(maxAgeMs / 1000))}${options.secureCookies ? "; Secure" : ""}`;
  // Changing the access token invalidates every session issued under the old one.
  // The fingerprint is stored with each session (and in backups), so it uses a
  // deliberately slow KDF, computed once, to make offline token guessing costly.
  const tokenFingerprint = accessToken
    ? scryptSync(accessToken, "media-codec-session-binding-v1", 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")
    : "";
  const hashSessionId = (id: string) => createHash("sha256").update(id).digest("hex");
  const csrfTokenFor = (id: string) => createHmac("sha256", accessToken).update(`media-codec-csrf-v1
${id}`).digest("base64url");

  function cleanupSessions(now = Date.now()): void {
    sessions.deleteExpired(now);
  }

  const addressOf = (req: Request) => req.ip ?? req.socket.remoteAddress ?? "unknown";

  function loginBucket(req: Request, now: number): WebhookBucket | null {
    if (loginLimit <= 0) return null;
    if (now - lastLoginCleanupAt >= loginWindowMs) {
      for (const [key, bucket] of loginBuckets) {
        if (now - bucket.windowStartedAt >= loginWindowMs) loginBuckets.delete(key);
      }
      lastLoginCleanupAt = now;
    }
    const key = addressOf(req);
    const current = loginBuckets.get(key);
    if (!current || now - current.windowStartedAt >= loginWindowMs) {
      if (!current && loginBuckets.size >= 10_000) return { count: loginLimit, windowStartedAt: now };
      const fresh = { count: 0, windowStartedAt: now };
      loginBuckets.set(key, fresh);
      return fresh;
    }
    return current;
  }

  /**
   * Compares a token, at most loginLimit wrong ones per address and window. After that it is no longer compared: a right
   * token gets the same 429 as a wrong one, so guessing on tells nothing. Null when the request has been answered.
   */
  function compareToken(req: Request, res: Response, provided: string, blockedMessage: string): boolean | null {
    const now = Date.now();
    const bucket = loginBucket(req, now);
    if (bucket && bucket.count >= loginLimit) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((bucket.windowStartedAt + loginWindowMs - now) / 1000))));
      res.status(429).json({ error: blockedMessage });
      return null;
    }
    if (provided && safeCompare(provided, accessToken)) return true;
    if (bucket) bucket.count += 1;
    return false;
  }

  // A valid session slides its idle expiry forward, capped by its absolute expiry.
  // The renewed cookie carries the same id; only Max-Age follows the new expiry.
  function lookup(req: Request): { idHash: string; csrfToken: string; renewedCookie: string | null } | null {
    const id = getCookie(req, SESSION_COOKIE);
    if (!id) return null;
    const idHash = hashSessionId(id);
    const session = sessions.get(idHash);
    if (!session) return null;
    const now = Date.now();
    const absoluteExpiresAt = session.absoluteExpiresAt ?? session.expiresAt;
    if (session.expiresAt <= now || absoluteExpiresAt <= now || !safeCompare(session.tokenFingerprint, tokenFingerprint)) {
      sessions.delete(idHash);
      return null;
    }
    const idleMs = session.idleTtlMs ?? ttlMs;
    const expiresAt = Math.min(now + idleMs, absoluteExpiresAt);
    let renewedCookie: string | null = null;
    if (expiresAt - session.expiresAt >= renewAfter(idleMs)) {
      sessions.set(idHash, { expiresAt, tokenFingerprint: session.tokenFingerprint, absoluteExpiresAt, ...(session.idleTtlMs ? { idleTtlMs: session.idleTtlMs } : {}) });
      renewedCookie = cookieHeader(id, expiresAt - now);
    }
    return { idHash, csrfToken: csrfTokenFor(id), renewedCookie };
  }

  /** A session first: it works on while its address is blocked. Answers the request itself when it is refused. */
  function authorize(req: Request, res: Response): boolean {
    if (!accessToken) return true;
    const active = lookup(req);
    if (active) {
      if (active.renewedCookie) res.setHeader("Set-Cookie", active.renewedCookie);
      return true;
    }
    const providedToken = getBearerToken(req) ?? req.header("x-media-codec-access-token") ?? "";
    // Without a token nothing is guessed: an expired session that keeps polling must not lock its owner out.
    const accepted = providedToken ? compareToken(req, res, providedToken, "Too many authentication attempts") : false;
    if (accepted === false) res.status(401).json({ error: "Unauthorized" });
    return accepted === true;
  }

  // Durations only, no secret: the sign-in screen and Instellingen say what the server really applies.
  const sessionPolicy = {
    idleMs: ttlMs,
    rememberedIdleMs: rememberedTtlMs > 0 ? rememberedTtlMs : 0,
    rememberedMaxMs: rememberedTtlMs > 0 ? rememberedMaxLifetimeMs : 0,
  };
  const authRouter = Router();
  authRouter.get("/session", (req, res) => {
    const active = lookup(req);
    if (active?.renewedCookie) res.setHeader("Set-Cookie", active.renewedCookie);
    res.json({ authenticated: !accessToken || Boolean(active), csrfToken: active?.csrfToken ?? null, sessionPolicy });
  });
  authRouter.post("/login", (req, res) => {
    if (!accessToken) {
      res.json({ authenticated: true, csrfToken: null });
      return;
    }
    const provided = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    const accepted = compareToken(req, res, provided, "Too many login attempts");
    if (accepted === null) return;
    if (!accepted) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    loginBuckets.delete(addressOf(req));
    cleanupSessions();
    if (sessions.count() >= MAX_ACTIVE_SESSIONS) {
      res.status(503).json({ error: "Session capacity reached" });
      return;
    }
    const id = createOpaqueToken();
    const now = Date.now();
    // "Dit apparaat onthouden": a longer idle TTL and cap; otherwise the default short session.
    const remember = req.body?.remember === true && rememberedTtlMs > 0;
    const idleMs = remember ? rememberedTtlMs : ttlMs;
    sessions.set(hashSessionId(id), {
      expiresAt: now + idleMs, tokenFingerprint, absoluteExpiresAt: now + (remember ? rememberedMaxLifetimeMs : maxLifetimeMs),
      ...(remember ? { idleTtlMs: rememberedTtlMs } : {}),
    });
    res.setHeader("Set-Cookie", cookieHeader(id, idleMs));
    res.json({ authenticated: true, csrfToken: csrfTokenFor(id) });
  });
  // Ends every session, this one included: for a lost or shared device. The auth router sits before the CSRF
  // middleware, so this handler checks the CSRF token itself.
  authRouter.post("/logout-all", (req, res) => {
    if (!accessToken) { res.status(204).send(); return; }
    const active = lookup(req);
    if (!active) { res.status(401).json({ error: "Unauthorized" }); return; }
    const provided = req.header("x-csrf-token") ?? "";
    if (!provided || !safeCompare(provided, active.csrfToken)) { res.status(403).json({ error: "Invalid CSRF token" }); return; }
    sessions.deleteAll();
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${options.secureCookies ? "; Secure" : ""}`);
    res.status(204).send();
  });
  authRouter.post("/logout", (req, res) => {
    const active = lookup(req);
    if (active) sessions.delete(active.idHash);
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${options.secureCookies ? "; Secure" : ""}`);
    res.status(204).send();
  });

  const accessMiddleware: RequestHandler = (req, res, next) => {
    const requestPath = req.originalUrl.split("?", 1)[0] ?? "/";
    if (
      !accessToken
      || requestPath === "/api/health"
      || requestPath === "/api/health/live"
      || requestPath === "/api/health/ready"
      || requestPath.startsWith("/api/webhooks")
    ) {
      next();
      return;
    }
    // Neither a session nor a right token resets the count here: another client on the same address may be guessing.
    if (authorize(req, res)) next();
  };

  const csrfMiddleware: RequestHandler = (req, res, next) => {
    if (!accessToken || ["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      next();
      return;
    }
    const active = lookup(req);
    if (!active) {
      // Bearer-authenticated API clients are not vulnerable to ambient-cookie CSRF.
      if (authorize(req, res)) next();
      return;
    }
    const provided = req.header("x-csrf-token") ?? "";
    if (!provided || !safeCompare(provided, active.csrfToken)) {
      res.status(403).json({ error: "Invalid CSRF token" });
      return;
    }
    next();
  };

  return { accessMiddleware, authRouter, csrfMiddleware };
}

export function createSecurityHeadersMiddleware(options: { hsts?: boolean } = {}): RequestHandler {
  return (_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'");
    if (options.hsts) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
  };
}

export function createWebhookSecurityMiddleware(options: SecurityOptions = {}): RequestHandler {
  const sharedSecret = options.webhookSharedSecret?.trim() ?? "";
  const limit = options.webhookRateLimitPerMinute ?? 120;
  const signatureMaxAgeMs = options.webhookSignatureMaxAgeMs ?? 5 * 60 * 1000;
  const buckets = new Map<string, WebhookBucket>();
  const seenNonces = new Map<string, number>();
  const windowMs = 60_000;
  let lastCleanupAt = 0;

  function rateLimitExceeded(req: Request, res: Parameters<RequestHandler>[1]): boolean {
    if (limit > 0) {
      const now = Date.now();
      if (now - lastCleanupAt >= windowMs) {
        for (const [bucketKey, existing] of buckets) {
          if (now - existing.windowStartedAt >= windowMs) buckets.delete(bucketKey);
        }
        lastCleanupAt = now;
      }
      if (buckets.size >= 10_000) {
        res.status(503).json({ error: "Webhook limiter capacity reached" });
        return true;
      }
      const key = `${req.ip}:${req.path}`;
      const bucket = buckets.get(key);

      if (!bucket || now - bucket.windowStartedAt >= windowMs) {
        buckets.set(key, {
          count: 1,
          windowStartedAt: now,
        });
      } else {
        bucket.count += 1;

        if (bucket.count > limit) {
          res.status(429).json({
            error: "Too many webhook requests",
          });
          return true;
        }
      }
    }
    return false;
  }

  return (req, res, next) => {
    if (sharedSecret) {
      const timestamp = req.header(WEBHOOK_TIMESTAMP_HEADER) ?? "";
      const nonce = req.header(WEBHOOK_NONCE_HEADER) ?? "";
      const signature = req.header(WEBHOOK_SIGNATURE_HEADER) ?? "";
      const hasSignedHeader = Boolean(timestamp || nonce || signature);

      if (hasSignedHeader) {
        const rawBody = getWebhookRawBody(req);
        const timestampSeconds = /^\d{10}$/.test(timestamp) ? Number(timestamp) : Number.NaN;
        const timestampMs = timestampSeconds * 1000;
        if (
          !rawBody
          || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)
          || !/^sha256=[a-f0-9]{64}$/.test(signature)
          || !Number.isFinite(timestampMs)
          || Math.abs(Date.now() - timestampMs) > signatureMaxAgeMs
        ) {
          res.status(401).json({ error: "Invalid webhook signature" });
          return;
        }
        const expected = createWebhookSignature({
          secret: sharedSecret,
          timestamp,
          nonce,
          method: req.method,
          path: req.originalUrl,
          body: rawBody,
        });
        if (!safeCompare(signature, expected)) {
          res.status(401).json({ error: "Invalid webhook signature" });
          return;
        }
        const now = Date.now();
        for (const [seenNonce, expiresAt] of seenNonces) {
          if (expiresAt <= now) seenNonces.delete(seenNonce);
        }
        if (seenNonces.has(nonce)) {
          res.status(409).json({ error: "Webhook request was already received" });
          return;
        }
        if (seenNonces.size >= 10_000) {
          res.status(503).json({ error: "Webhook replay cache capacity reached" });
          return;
        }
        seenNonces.set(nonce, now + signatureMaxAgeMs);
        if (rateLimitExceeded(req, res)) return;
        next();
        return;
      }

      // The Sonarr and Radarr webhooks: they can send a fixed header but not
      // sign a request. The Tdarr Flow reporters send only the signature above.
      const providedSecret = req.header("x-media-codec-webhook-secret") ?? "";

      if (!providedSecret || !safeCompare(providedSecret, sharedSecret)) {
        res.status(401).json({
          error: "Unauthorized",
        });
        return;
      }
    }

    if (rateLimitExceeded(req, res)) return;
    next();
  };
}
