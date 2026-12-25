import { type CSSProperties, type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";

import { apiFetch, readApiJson, setCsrfToken } from "../lib/auth";
import { formatSessionDuration, type SessionPolicy } from "../lib/sessionPolicy";
import { NEUTRAL_TINTS } from "../lib/spineColor";
import { BrandMark } from "./BrandMark";
import "./AuthGate.css";

type SessionPayload = { authenticated: boolean; csrfToken: string | null; sessionPolicy?: SessionPolicy };

type BlankSpine = { width: number; height: number; tint: string; title: number; lean: boolean };

/**
 * The spines around the sign-in case: the shelves of the collection, but with blank titles, so nobody without the token
 * sees what is on them. Every visit draws the same ones (a fixed seed) in the tints the library gives a title without a
 * poster. The heights are those of real cases (Blu-ray, DVD, box), the widths differ like file sizes do.
 */
const SPINES: ReadonlyArray<ReadonlyArray<BlankSpine>> = (() => {
  let seed = 20261225;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const row = (count: number, leaning: boolean) => {
    let previous = -1;
    return Array.from({ length: count }, (_, index): BlankSpine => {
      let tint = Math.floor(next() * NEUTRAL_TINTS.length);
      if (tint === previous) tint = (tint + 1) % NEUTRAL_TINTS.length;
      previous = tint;
      const size = next();
      const format = next();
      return {
        width: size < 0.62 ? 28 + Math.round(next() * 18) : size < 0.9 ? 50 + Math.round(next() * 20) : 84 + Math.round(next() * 20),
        height: format < 0.5 ? 88 : format < 0.85 ? 94 : 100,
        tint: NEUTRAL_TINTS[tint]!,
        title: 26 + Math.round(next() * 34),
        lean: leaning && index % 11 === 5,
      };
    });
  };
  return [row(56, false), row(30, true), row(30, true), row(56, false)];
})();

/** Leaning cases rest on the neighbour towards the form, so on the left of it they lean to the right. */
function BlankSpines({ row, side }: { row: number; side: "above" | "left" | "right" | "below" }) {
  return (
    <div aria-hidden="true" className={`auth-gate__spines auth-gate__spines--${side}`}>
      {SPINES[row]!.map((spine, index) => (
        <span
          className={`auth-gate__spine${spine.lean ? " auth-gate__spine--lean" : ""}`}
          key={index}
          style={{ width: `${spine.width}px`, height: `${spine.height}%`, "--tint": spine.tint, "--title": `${spine.title}%` } as CSSProperties}
        />
      ))}
    </div>
  );
}

function sessionFailureMessage(caught: unknown): string {
  if (caught instanceof Error && /antwoordde niet binnen/i.test(caught.message)) {
    return "De verbinding met de server is verlopen. We konden je sessie niet controleren. Probeer opnieuw.";
  }
  return "Verbinding met de server mislukt. We konden je sessie niet controleren. Probeer opnieuw.";
}

/** The server refuses every token for a while after too many wrong ones; Retry-After says for how many seconds. */
function tooManyAttemptsMessage(response: Response): string {
  const seconds = Math.ceil(Number(response.headers?.get?.("retry-after")));
  const wait = seconds > 0 ? `${seconds} ${seconds === 1 ? "seconde" : "seconden"}` : "een minuut";
  return `Te veel pogingen met een verkeerd token. Probeer het over ${wait} opnieuw.`;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionPayload | null>(null);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  // On by default: a personal device stays signed in for 30 idle days; a shared one turns it off.
  const [remember, setRemember] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [policy, setPolicy] = useState<SessionPolicy | null>(null);
  // An older server sends no policy: the choice stays, its texts name no numbers.
  const rememberOffered = policy == null || policy.rememberedIdleMs > 0;
  const [error, setError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const checkSession = useCallback(async () => {
    setSessionError(null);
    try {
      const response = await apiFetch("/api/auth/session");
      if (response.status === 401 || response.status === 403) {
        setCsrfToken(null);
        setError(null);
        setSession({ authenticated: false, csrfToken: null });
        return;
      }
      if (!response.ok) {
        setCsrfToken(null);
        setSession({ authenticated: false, csrfToken: null });
        setSessionError("De server kan je sessie momenteel niet controleren. Probeer opnieuw.");
        return;
      }

      const payload = await readApiJson<SessionPayload>(response, "De sessiecontrole mislukte");
      setCsrfToken(payload.csrfToken);
      if (payload.sessionPolicy) setPolicy(payload.sessionPolicy);
      setSession(payload);
    } catch (caught) {
      setCsrfToken(null);
      setSession({ authenticated: false, csrfToken: null });
      setSessionError(sessionFailureMessage(caught));
    }
  }, []);

  useEffect(() => {
    const expire = () => {
      setCsrfToken(null);
      setError("Je sessie is verlopen. Meld je opnieuw aan om verder te gaan.");
      setSession({ authenticated: false, csrfToken: null });
    };
    const signedOutEverywhere = () => {
      setCsrfToken(null);
      setError(null);
      setNotice("Je bent op alle apparaten afgemeld.");
      setSession({ authenticated: false, csrfToken: null });
    };
    window.addEventListener("media-codec-auth-expired", expire);
    window.addEventListener("media-codec-signed-out-everywhere", signedOutEverywhere);
    void checkSession();
    return () => {
      window.removeEventListener("media-codec-auth-expired", expire);
      window.removeEventListener("media-codec-signed-out-everywhere", signedOutEverywhere);
    };
  }, [checkSession]);

  useEffect(() => {
    if (session?.authenticated === false && !navigator.userAgent.includes("jsdom")) window.scrollTo({ left: 0, top: 0 });
  }, [session?.authenticated]);

  async function retrySessionCheck() {
    setBusy(true);
    try {
      await checkSession();
    } finally {
      setBusy(false);
    }
  }

  async function login(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    setBusy(true);

    try {
      const response = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, remember: rememberOffered && remember }),
      });

      if (response.status === 401 || response.status === 403 || response.status === 400) {
        setError("Het toegangstoken is ongeldig. Controleer het token en probeer opnieuw.");
        return;
      }
      if (response.status === 429) {
        setError(tooManyAttemptsMessage(response));
        return;
      }
      if (!response.ok) {
        setError(response.status >= 500
          ? "De server kan je momenteel niet aanmelden. Probeer het straks opnieuw."
          : "Aanmelden is niet gelukt. Probeer opnieuw.");
        return;
      }

      const payload = await readApiJson<SessionPayload>(response, "Aanmelden mislukte");
      setCsrfToken(payload.csrfToken);
      setToken("");
      setShowToken(false);
      setSessionError(null);
      setSession(payload);
    } catch (caught) {
      setError(caught instanceof Error && /antwoordde niet binnen/i.test(caught.message)
        ? "De verbinding is verlopen voordat de server reageerde. Probeer opnieuw."
        : "Verbinding met de server mislukt. Controleer je verbinding en probeer opnieuw.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setError(null);
    setBusy(true);

    try {
      const response = await apiFetch("/api/auth/logout", { method: "POST" });
      if (!response.ok && response.status !== 401) {
        throw new Error(`Afmelden mislukt (${response.status})`);
      }

      setCsrfToken(null);
      setSession({ authenticated: false, csrfToken: null });
      setError(null);
    } catch {
      setError("Afmelden is niet voltooid. Je dashboardsessie blijft actief; probeer opnieuw.");
    } finally {
      setBusy(false);
    }
  }

  if (session === null) {
    return (
      <main className="auth-shell auth-gate auth-shell--loading">
        <div className="login-loading" role="status"><BrandMark height={28} />Sessie controleren…</div>
      </main>
    );
  }
  if (!session.authenticated) {
    return (
      <main className="auth-shell auth-gate">
        <div className="auth-gate__room">
          <div className="auth-gate__shelf auth-gate__shelf--above"><BlankSpines row={0} side="above" /></div>
          <div className="auth-gate__shelf">
            <BlankSpines row={1} side="left" />
            {/* The one case that faces the visitor: its band carries the mark, its cover is the form. */}
            <form aria-labelledby="login-title" aria-describedby={error ? "login-error" : undefined} className="login-panel" onSubmit={(event) => void login(event)}>
              <p className="auth-gate__band"><BrandMark height={18} />Media Codec</p>
              <h1 id="login-title">Aanmelden</h1>
              {notice ? <p className="login-help" role="status">{notice}</p> : null}
              {sessionError ? (
                <div className="login-session-error">
                  <p className="login-error" role="alert">{sessionError}</p>
                  <button className="login-retry" disabled={busy} onClick={() => void retrySessionCheck()} type="button">
                    {busy ? "Sessie controleren…" : "Sessie opnieuw controleren"}
                  </button>
                </div>
              ) : null}
              {/* A fixed account name, so a password manager files the token under this dashboard. */}
              <input autoComplete="username" hidden name="username" readOnly tabIndex={-1} type="text" value="Media Codec Dashboard" />
              <div className="login-field">
                <label htmlFor="access-token">Toegangstoken</label>
                <div className="login-field__control">
                  <input autoComplete="current-password" id="access-token" name="password" aria-describedby="login-help" aria-invalid={Boolean(error)} onChange={(event) => setToken(event.target.value)} required spellCheck={false} type={showToken ? "text" : "password"} value={token} />
                  <button aria-label={showToken ? "Toegangstoken verbergen" : "Toegangstoken tonen"} aria-pressed={showToken} onClick={() => setShowToken((current) => !current)} type="button">{showToken ? "Verbergen" : "Tonen"}</button>
                </div>
                <p id="login-help" className="login-help">Ingesteld bij de installatie van het dashboard.</p>
              </div>
              {rememberOffered ? (
                <label className="login-remember">
                  <input checked={remember} onChange={(event) => setRemember(event.target.checked)} type="checkbox" />
                  <span>Dit apparaat onthouden <small>{remember
                    ? `${policy ? formatSessionDuration(policy.rememberedIdleMs) : "Langer"} aangemeld blijven`
                    : `afmelden na ${policy ? formatSessionDuration(policy.idleMs) : "een tijd"} zonder gebruik`}</small></span>
                </label>
              ) : null}
              {error ? <p id="login-error" className="login-error" role="alert">{error}</p> : null}
              <button className="login-submit" disabled={busy} type="submit">{busy ? "Aanmelden…" : "Aanmelden"}</button>
            </form>
            <BlankSpines row={2} side="right" />
          </div>
          <div className="auth-gate__shelf auth-gate__shelf--below"><BlankSpines row={3} side="below" /></div>
        </div>
      </main>
    );
  }
  return <>{error ? <p className="operations-error" role="alert">{error}</p> : null}{session.csrfToken ? <button className="auth-logout" disabled={busy} onClick={() => void logout()} title="Afmelden" type="button"><span aria-hidden="true" className="auth-logout__icon"><svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></svg></span> {busy ? "Afmelden…" : "Afmelden"}</button> : null}{children}</>;
}
