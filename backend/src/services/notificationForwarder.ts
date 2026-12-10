// Opt-in delivery of new operational notifications to an external receiver such
// as ntfy or a generic webhook. The URL (which may embed a private ntfy topic) and
// the optional bearer token are read from files and never logged. Delivery is
// fire-and-forget: a slow or failing receiver never delays or breaks the caller.

export type ForwardedNotification = { kind: string; severity: "info" | "warning" | "critical"; title: string; message: string; createdAt: string };

export type NotificationForwarder = { forward: (notification: ForwardedNotification) => void };

const SEVERITY_RANK = { info: 0, warning: 1, critical: 2 } as const;
const NTFY_PRIORITY = { info: "default", warning: "high", critical: "urgent" } as const;

export function createNotificationForwarder(options: {
  url: string;
  token?: string | null;
  minSeverity?: ForwardedNotification["severity"];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onError?: (message: string) => void;
}): NotificationForwarder {
  const target = new URL(options.url);
  if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error("Notification URL must use http or https");
  const minimum = SEVERITY_RANK[options.minSeverity ?? "warning"];
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5_000;
  // Only the host is safe to mention; the path can be a secret ntfy topic.
  const receiver = target.host;

  async function send(notification: ForwardedNotification): Promise<void> {
    const headers: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      // ntfy reads these headers; other receivers can ignore them. Header values
      // must be Latin-1, so the Dutch title also travels in the body.
      title: toHeaderValue(`Media Codec Dashboard: ${notification.title}`),
      priority: NTFY_PRIORITY[notification.severity],
      tags: notification.severity === "critical" ? "rotating_light" : notification.severity === "warning" ? "warning" : "information_source",
      "x-media-codec-kind": notification.kind,
    };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    const response = await fetchImpl(target, {
      method: "POST",
      headers,
      body: `${notification.title}\n${notification.message}`.slice(0, 3_500),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }

  return {
    forward(notification) {
      if (SEVERITY_RANK[notification.severity] < minimum) return;
      void send(notification).catch((error: unknown) => {
        const reason = error instanceof Error ? error.name === "TimeoutError" ? "timeout" : error.message : "unknown error";
        options.onError?.(`External notification to ${receiver} failed (${notification.kind}): ${reason}`);
      });
    },
  };
}

function toHeaderValue(value: string): string {
  return value.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").slice(0, 200);
}
