import { useEffect } from "react";
import { formatCount, formatDateTime } from "../lib/formatters";

/** `resolvedAt` (additive, Afwerking slice 6): the server resolved a sync notification after a later successful sync. */
export type OperationalNotification = { id: number; kind?: string; severity: string; title: string; message: string; createdAt: string; acknowledgedAt: string | null; resolvedAt?: string | null };

// Sync notifications stored before 14 November 2026 carry an English title; the
// server now stores these kinds with the same Dutch titles. Presentation only:
// grouping and acknowledgement keep using the stored row.
const DUTCH_TITLES: Record<string, string> = {
  "backlog-threshold": "Inventarisdrempel bereikt",
  "sync-degraded": "Synchronisatie vraagt aandacht",
  "sync-failed": "Synchronisatie mislukt",
};

export function notificationTitle(item: { kind?: string; title: string }): string {
  return (item.kind ? DUTCH_TITLES[item.kind] : undefined) ?? item.title;
}

// Recovery notices stored before 19 November 2026 said "1 herstelresultaten zijn" and repeated a title per result.
const LEGACY_SINGULAR: Array<[string, string]> = [
  ["1 herstelresultaten zijn ", "1 herstelresultaat is "],
  ["1 bronnen zijn ", "1 bron is "],
  ["1 hersteltaken zijn ", "1 hersteltaak is "],
];

/**
 * The message as shown: for recovery notices stored before the server wording was fixed, the singular for one and
 * each title once ("A (2) · B"); after an ellipsis the stored names are only the first few, so no count is added.
 */
export function notificationMessage(item: { kind?: string; message: string }): string {
  if (!item.kind?.startsWith("recovery-")) return item.message;
  let message = item.message;
  for (const [plural, singular] of LEGACY_SINGULAR) if (message.startsWith(plural)) message = singular + message.slice(plural.length);
  const split = message.indexOf(". ");
  if (split < 0) return message;
  const names = message.slice(split + 2).split(" · ");
  const truncated = names.at(-1) === "…";
  const counts = new Map<string, number>();
  for (const name of truncated ? names.slice(0, -1) : names) counts.set(name, (counts.get(name) ?? 0) + 1);
  if (counts.size === names.length - (truncated ? 1 : 0)) return message;
  const unique = [...counts.entries()].map(([name, count]) => count > 1 && !truncated ? `${name} (${count})` : name);
  return `${message.slice(0, split + 2)}${[...unique, ...(truncated ? ["…"] : [])].join(" · ")}`;
}

/** Still asks for action: not informational, not acknowledged and not resolved by a later sync. */
function isOpen(item: OperationalNotification): boolean {
  return !item.acknowledgedAt && !item.resolvedAt && item.severity !== "info";
}

export function groupOperationalNotifications(items: OperationalNotification[]) {
  const groups = new Map<string, { key: string; item: OperationalNotification; occurrences: number }>();
  for (const item of items) {
    if (!isOpen(item)) continue;
    const key = JSON.stringify([item.kind ?? "", item.severity, item.title, item.message]);
    const existing = groups.get(key);
    if (existing) {
      existing.occurrences += 1;
      if (Date.parse(item.createdAt) > Date.parse(existing.item.createdAt)) existing.item = item;
    } else groups.set(key, { key, item, occurrences: 1 });
  }
  const rank = (severity: string) => severity === "critical" ? 0 : severity === "warning" ? 1 : 2;
  return [...groups.values()].sort((a, b) => rank(a.item.severity) - rank(b.item.severity) || Date.parse(b.item.createdAt) - Date.parse(a.item.createdAt));
}

export type RecentNotificationGroup = { key: string; title: string; kind?: string; resolved: boolean; items: OperationalNotification[]; first: string; last: string };

/**
 * History: informational notices and sync notices a later sync resolved, one group per type (resolved apart from
 * informational), entries newest first, groups by their newest entry. Acknowledged rows stay out, as before.
 */
export function groupRecentNotifications(items: OperationalNotification[]): RecentNotificationGroup[] {
  const groups = new Map<string, RecentNotificationGroup>();
  for (const item of items) {
    if (item.acknowledgedAt || isOpen(item)) continue;
    const title = notificationTitle(item);
    const resolved = Boolean(item.resolvedAt);
    const key = JSON.stringify([item.kind ?? "", title, resolved]);
    const group = groups.get(key) ?? { key, title, kind: item.kind, resolved, items: [], first: item.createdAt, last: item.createdAt };
    group.items.push(item);
    if (Date.parse(item.createdAt) < Date.parse(group.first)) group.first = item.createdAt;
    if (Date.parse(item.createdAt) > Date.parse(group.last)) group.last = item.createdAt;
    groups.set(key, group);
  }
  const newest = (left: OperationalNotification, right: OperationalNotification) => Date.parse(right.createdAt) - Date.parse(left.createdAt);
  return [...groups.values()]
    .map((group) => ({ ...group, items: [...group.items].sort(newest) }))
    .sort((left, right) => Date.parse(right.last) - Date.parse(left.last));
}

const dayFormatter = new Intl.DateTimeFormat("nl-BE", { day: "numeric", month: "short" });
const dayOnlyFormatter = new Intl.DateTimeFormat("nl-BE", { day: "numeric" });

/** "19 nov.", "11–19 nov." or "28 okt. – 3 nov."; local calendar days. */
export function formatDayRange(first: string, last: string): string {
  const from = new Date(first);
  const to = new Date(last);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return formatDateTime(last);
  const sameMonth = from.getFullYear() === to.getFullYear() && from.getMonth() === to.getMonth();
  if (sameMonth && from.getDate() === to.getDate()) return dayFormatter.format(to);
  if (sameMonth) return `${dayOnlyFormatter.format(from)}–${dayFormatter.format(to)}`;
  return `${dayFormatter.format(from)} – ${dayFormatter.format(to)}`;
}

export function OperationalNotifications({ items }: { items: OperationalNotification[] }) {
  const groups = groupOperationalNotifications(items);
  const recent = groupRecentNotifications(items);
  const recentCount = recent.reduce((sum, group) => sum + group.items.length, 0);
  useEffect(() => {
    if (window.location.hash === "#notifications") document.getElementById("notifications")?.scrollIntoView?.({ block: "start" });
  }, []);

  return <article className="ins-block" id="notifications">
    <div className="ins-block__head"><h3>Operationele meldingen</h3><span>{formatCount(groups.length)} open</span></div>
    {groups.length > 0 ? <ul aria-label="Open meldingen" className="ins-list">{groups.map(({ key, item, occurrences }) => <li key={key}>
      <span aria-hidden="true" className={`ins-dot ins-dot--${item.severity}`} /><span className="sr-only">{severityLabel(item.severity)}</span><p><strong>{notificationTitle(item)}</strong><small>{notificationMessage(item)}</small>
        <small>{occurrences > 1 ? `${occurrences} gelijke meldingen · ` : ""}{formatDateTime(item.createdAt)}</small>
        <a href={notificationHref(item.kind)}>{notificationLinkLabel(item.kind)}</a>
      </p></li>)}</ul> : <p className="ins-empty">Geen open meldingen.</p>}
    {recent.length > 0 ? <details className="ins-fold ins-recent">
      <summary><span><strong>Recente gebeurtenissen ({formatCount(recentCount)})</strong></span></summary>
      {recent.map((group) => <details className="ins-recent__group" key={group.key}>
        <summary><strong>{group.title}</strong><small>{[group.resolved ? "opgelost" : null, group.items.length > 1 ? `${formatCount(group.items.length)} keer` : null, formatDayRange(group.first, group.last)].filter(Boolean).join(" · ")}</small></summary>
        <ul className="ins-recent__entries">{group.items.map((item) => <li key={item.id}><span>{notificationMessage(item)}</span><small>{formatDateTime(item.createdAt)}{item.resolvedAt ? ` · opgelost ${formatDateTime(item.resolvedAt)}` : ""}</small></li>)}</ul>
        <a href={notificationHref(group.kind)}>{notificationLinkLabel(group.kind)}</a>
      </details>)}
    </details> : null}
    <p className="ins-note">Identieke open meldingen zijn gebundeld; een geslaagde latere sync lost een syncmelding op. Actuele blockers staan in Verwerking.</p>
  </article>;
}

function notificationHref(kind?: string): string {
  if (kind?.startsWith("sync")) return "/settings#source-monitoring";
  if (kind?.startsWith("recovery-")) return "/processing#processing-recovery";
  return "/processing";
}

function notificationLinkLabel(kind?: string): string {
  if (kind?.startsWith("sync")) return "Controleer bronnen";
  if (kind?.startsWith("recovery-")) return "Bekijk herstel";
  return "Bekijk Verwerking";
}

function severityLabel(severity: string): string {
  if (severity === "critical") return "Kritiek";
  if (severity === "warning") return "Aandacht";
  if (severity === "info") return "Informatie";
  return "Ernst onbekend";
}
