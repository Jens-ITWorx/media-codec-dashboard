import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";

import { apiFetch, readApiJson, setCsrfToken } from "../lib/auth";
import "./AuthGate.css";
import { MediaJourney } from "./MediaJourney";

type SessionPayload = { authenticated: boolean; csrfToken: string | null };

function sessionFailureMessage(caught: unknown): string {
  if (caught instanceof Error && /antwoordde niet binnen/i.test(caught.message)) {
    return "De verbinding met de server is verlopen. We konden je sessie niet controleren. Probeer opnieuw.";
  }
  return "Verbinding met de server mislukt. We konden je sessie niet controleren. Probeer opnieuw.";
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionPayload | null>(null);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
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
    window.addEventListener("media-codec-auth-expired", expire);
    void checkSession();
    return () => window.removeEventListener("media-codec-auth-expired", expire);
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
    setBusy(true);

    try {
      const response = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });

      if (response.status === 401 || response.status === 403 || response.status === 400) {
        setError("Het toegangstoken is ongeldig. Controleer het token en probeer opnieuw.");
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
        <div className="login-loading" role="status">Sessie controleren…</div>
      </main>
    );
  }
  if (!session.authenticated) {
    return (
      <main className="auth-shell auth-gate">
        <header className="splash-brand">
          <img alt="" height="40" src="/media-codec-dashboard-icon.svg" width="40" />
          <strong>Media Fidelity Control</strong>
        </header>
        <section className="splash-intro" aria-labelledby="splash-title">
          <h1 id="splash-title">Je mediabibliotheek</h1>
          <p className="splash-description">Bekijk de beeldkwaliteit van je films en series, volg lopende omzettingen en zie hoeveel ruimte ze besparen.</p>
        </section>
        <form aria-labelledby="login-title" aria-describedby={error ? "login-error" : undefined} className="login-panel" onSubmit={(event) => void login(event)}>
          <div className="login-intro">
            <h2 id="login-title">Welkom terug</h2>
          </div>
          {sessionError ? (
            <div className="login-session-error">
              <p className="login-error" role="alert">{sessionError}</p>
              <button className="login-retry" disabled={busy} onClick={() => void retrySessionCheck()} type="button">
                {busy ? "Sessie controleren…" : "Sessie opnieuw controleren"}
              </button>
            </div>
          ) : null}
          <div className="login-field">
            <label htmlFor="access-token">Toegangstoken</label>
            <div className="login-field__control">
              <input autoComplete="current-password" id="access-token" aria-describedby="login-help" aria-invalid={Boolean(error)} onChange={(event) => setToken(event.target.value)} required type={showToken ? "text" : "password"} value={token} />
              <button aria-label={showToken ? "Toegangstoken verbergen" : "Toegangstoken tonen"} aria-pressed={showToken} onClick={() => setShowToken((current) => !current)} type="button">{showToken ? "Verberg" : "Toon"}</button>
            </div>
          </div>
          <p id="login-help" className="login-help">Gebruik het toegangstoken van de dashboardbeheerder.</p>
          {error ? <p id="login-error" className="login-error" role="alert">{error}</p> : null}
          <button className="login-submit" disabled={busy} type="submit">{busy ? "Aanmelden…" : "Aanmelden"}</button>
        </form>
        <MediaJourney />
      </main>
    );
  }
  return <>{error ? <p className="operations-error" role="alert">{error}</p> : null}{session.csrfToken ? <button className="auth-logout" disabled={busy} onClick={() => void logout()} title="Afmelden" type="button"><span aria-hidden="true" className="auth-logout__icon"><svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></svg></span> {busy ? "Afmelden…" : "Afmelden"}</button> : null}{children}</>;
}
