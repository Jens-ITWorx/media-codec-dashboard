let csrfToken: string | null = null;

const DEFAULT_TIMEOUT_MS = 45_000;
export const NETWORK_UNREACHABLE_MESSAGE = "Server niet bereikbaar. Controleer je verbinding.";

function requestReference(response: Response): string | null {
  return response.headers?.get?.("x-request-id")
    ?? response.headers?.get?.("x-correlation-id")
    ?? null;
}

function withReference(message: string, response: Response): string {
  const reference = requestReference(response);
  return reference ? `${message} Referentie: ${reference}.` : message;
}

export function setCsrfToken(value: string | null): void {
  csrfToken = value;
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (csrfToken && !["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers.set("x-csrf-token", csrfToken);
  }

  const controller = new AbortController();
  const suppliedSignal = init.signal;
  let timedOut = false;
  const relayAbort = () => controller.abort(suppliedSignal?.reason);
  if (suppliedSignal?.aborted) relayAbort();
  else suppliedSignal?.addEventListener("abort", relayAbort, { once: true });
  const timeout = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Request timed out", "TimeoutError"));
  }, DEFAULT_TIMEOUT_MS);

  try {
    const response = await fetch(input, { ...init, credentials: "same-origin", headers, signal: controller.signal });
    if (response.status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event("media-codec-auth-expired"));
    return response;
  } catch (caught) {
    if (timedOut) {
      throw new Error("De server antwoordde niet binnen 45 seconden. Probeer opnieuw of controleer de serverstatus.", { cause: caught });
    }
    // The browser reports an unreachable server as a TypeError in English ("Failed to fetch", "Load failed").
    // An aborted request stays what it is, so callers keep ignoring it.
    if (caught instanceof TypeError && !controller.signal.aborted) {
      throw new Error(NETWORK_UNREACHABLE_MESSAGE, { cause: caught });
    }
    throw caught;
  } finally {
    globalThis.clearTimeout(timeout);
    suppliedSignal?.removeEventListener("abort", relayAbort);
  }
}

/**
 * Decodeert API-responses op één plaats, zodat een lege reverse-proxyresponse of
 * HTML-foutpagina nooit als de technische melding `Unexpected end of JSON input`
 * bij een operator terechtkomt.
 */
export async function readApiJson<T>(response: Response, context: string): Promise<T> {
  try {
    if (typeof response.text === "function") {
      const body = await response.text();
      if (!body.trim()) throw new Error("empty response");
      return JSON.parse(body) as T;
    }

    // A few lightweight test doubles expose only json(); keeping this fallback
    // also makes the decoder work with Response-compatible adapters.
    return await response.json() as T;
  } catch {
    throw new Error(withReference(`${context}: de server gaf geen bruikbaar antwoord. Probeer opnieuw.`, response));
  }
}

export function apiFailureMessage(response: Response, message: string): string {
  return withReference(`${message} (${response.status})`, response);
}

export async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await readApiJson<{ error?: string; detail?: string }>(response, fallback);
    return withReference(payload.error ?? payload.detail ?? `${fallback} (${response.status})`, response);
  } catch {
    return apiFailureMessage(response, fallback);
  }
}
