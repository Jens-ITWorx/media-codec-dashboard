import { useEffect, useState } from "react";

import { apiFetch, setCsrfToken } from "../lib/auth";
import { formatSessionDuration, type SessionPolicy } from "../lib/sessionPolicy";

function policyText(policy: SessionPolicy | null): string {
  if (!policy) return "Met ‘Dit apparaat onthouden’ blijf je langer aangemeld; zonder die keuze eindigt de sessie na een tijd zonder gebruik.";
  const short = `de sessie eindigt na ${formatSessionDuration(policy.idleMs)} zonder gebruik`;
  if (policy.rememberedIdleMs === 0) return `Onthouden staat uit op de server: ${short}.`;
  return `Met ‘Dit apparaat onthouden’ blijf je aangemeld zolang je het dashboard binnen ${formatSessionDuration(policy.rememberedIdleMs)} opent, hoogstens ${formatSessionDuration(policy.rememberedMaxMs)}. Zonder die keuze eindigt de sessie na ${formatSessionDuration(policy.idleMs)} zonder gebruik.`;
}

/**
 * Aanmelding in Instellingen: how long this device stays signed in, and one way to end every session (a lost or
 * shared device). Signing out everywhere asks once more, since it signs out this device too.
 */
export function SessionAccess() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [policy, setPolicy] = useState<SessionPolicy | null>(null);

  useEffect(() => {
    let current = true;
    void apiFetch("/api/auth/session")
      .then(async (response) => (response.ok ? (await response.json() as { sessionPolicy?: SessionPolicy }).sessionPolicy ?? null : null))
      .then((next) => { if (current) setPolicy(next); })
      .catch(() => undefined);
    return () => { current = false; };
  }, []);

  async function signOutEverywhere() {
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch("/api/auth/logout-all", { method: "POST" });
      if (response.status === 401) {
        // This device's session had already ended, so the server signed nothing out: never report success.
        // apiFetch already announced the expired session; sign in again, then sign out everywhere again.
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      setCsrfToken(null);
      window.dispatchEvent(new Event("media-codec-signed-out-everywhere"));
    } catch {
      setError("Afmelden op alle apparaten is niet gelukt. Je sessies blijven actief; probeer opnieuw.");
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ins-sec" id="session-access">
      <h3>Aanmelding</h3>
      <p className="ins-sec__support">{policyText(policy)}</p>
      <p className="ins-text">Apparaat kwijt of gedeeld? Meld overal af. Daarna meld je op elk apparaat opnieuw aan met het toegangstoken.</p>
      {error ? <p className="login-error" role="alert">{error}</p> : null}
      {confirming ? (
        <p className="ins-text">
          <strong>Alle apparaten, ook dit, worden afgemeld.</strong>{" "}
          <button className="ds-button" disabled={busy} onClick={() => void signOutEverywhere()} type="button">{busy ? "Afmelden…" : "Ja, overal afmelden"}</button>{" "}
          <button className="ds-button" disabled={busy} onClick={() => setConfirming(false)} type="button">Annuleren</button>
        </p>
      ) : (
        <button className="ds-button" disabled={busy} onClick={() => setConfirming(true)} type="button">Overal afmelden</button>
      )}
    </section>
  );
}
