import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { ROUTE_PATHS } from "../../lib/navigation";
import type { Freshness, SystemSignal } from "../../lib/systemSignal";
import type { DashboardRoute } from "../../lib/types";

/**
 * How a mounted screen that shows the blocker as its own heading (Overzicht, Verwerking) claims it from the shell. While
 * a claim is held the shell hides the visible blocker line; its live region stays mounted and says what the claiming
 * screen would say, so there is one announcement and nothing is said twice when the screen comes or goes. A screen
 * that is not mounted (its chunk still loads, it failed to load, or it threw) holds no claim, so the line is there.
 */
export type BlockerClaims = { release: (id: symbol) => void; set: (id: symbol, announcement: string) => void };
const BlockerClaimContext = createContext<BlockerClaims | null>(null);

/** The shell's side of the claim: what to provide to its page, and the announcement of the newest claim (null without one). */
export function useBlockerClaims(): { claimed: string | null; claims: BlockerClaims } {
  const [claims, setClaims] = useState<ReadonlyMap<symbol, string>>(() => new Map());
  const api = useMemo<BlockerClaims>(() => ({
    release: (id) => setClaims((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    }),
    // The same text again changes nothing, so a claim never re-renders the shell in a loop.
    set: (id, announcement) => setClaims((previous) => previous.get(id) === announcement ? previous : new Map(previous).set(id, announcement)),
  }), []);
  const values = [...claims.values()];
  return { claimed: values.length > 0 ? values[values.length - 1]! : null, claims: api };
}

/** Lets the screens under it claim the blocker (`useBlockerClaims` gives `claims`). */
export function BlockerClaimProvider({ children, claims }: { children: ReactNode; claims: BlockerClaims }) {
  return <BlockerClaimContext.Provider value={claims}>{children}</BlockerClaimContext.Provider>;
}

/**
 * Claims the blocker for as long as the calling screen is mounted, with what it announces. True inside a shell (the
 * shell then announces), false standalone (the screen announces itself).
 */
function useBlockerClaim(announcement: string): boolean {
  const claims = useContext(BlockerClaimContext);
  const [id] = useState(() => Symbol("blocker-claim"));
  useLayoutEffect(() => { claims?.set(id, announcement); }, [claims, id, announcement]);
  useLayoutEffect(() => claims ? () => claims.release(id) : undefined, [claims, id]);
  return claims !== null;
}

/**
 * The live announcement of a screen that shows the blocker itself. It claims the blocker from the shell; only without
 * a shell does it render its own live region (always mounted, so a blocker is announced once).
 */
export function BlockerAnnouncement({ text }: { text: string }) {
  const inShell = useBlockerClaim(text);
  return inShell ? null : <span className="sr-only" role="status">{text}</span>;
}

const CLOCK = new Intl.DateTimeFormat("nl-BE", { hour: "2-digit", minute: "2-digit", hour12: false });

/** The tab of Verwerking or the section of Instellingen that holds the blocker, as it appears in the address. */
export function blockerSuffix(signal: SystemSignal): string {
  const { event } = signal;
  if (!event) return "";
  const target = signal.todo.find((item) => item.key === event.key)?.target;
  if (target?.route === "processing") return `?tab=${target.tab}`;
  if (target?.route === "settings") return `#${target.section}`;
  return "";
}

/** What blocks, or that Tdarr does not answer when no event names it. Null when nothing blocks. */
export function currentBlocker(signal: Pick<SystemSignal, "event" | "status">): { title: string; detail?: string; route: DashboardRoute } | null {
  if (signal.event) return signal.event;
  if (signal.status === "unreachable") return { title: "Tdarr antwoordt niet", detail: "Of er nu iets loopt, is niet te zien.", route: "processing" };
  return null;
}

/** "Laatst bijgewerkt om 14:01. Wat van Tdarr komt, is onbekend." while the data is old; null while it is current. */
export function staleText(freshness: Freshness): string | null {
  if (!freshness.stale) return null;
  const when = freshness.lastSuccessfulAt == null ? "Nog niets bijgewerkt." : `Laatst bijgewerkt om ${CLOCK.format(freshness.lastSuccessfulAt)}.`;
  return `${when} Wat van Tdarr komt, is onbekend.`;
}

/** The one sentence a screen reader hears once: what blocks, its detail and how old the data is. Empty without either. */
export function blockerAnnouncement(block: { title: string; detail?: string } | null, stale: string | null): string {
  const parts = [block?.title, block?.detail, stale].filter((part): part is string => Boolean(part)).map((part) => part.replace(/\.$/, ""));
  return parts.length > 0 ? `${parts.join(". ")}.` : "";
}

/**
 * What a screen that shows the blocker as its heading (Overzicht, Verwerking) shows of it, also before its data is
 * there (while loading, or when the first load failed): the claim with its announcement (`BlockerAnnouncement`) and a
 * "Blokkade" section with the blocker as heading and the stale time. Nothing visible without either.
 */
export function OwnBlocker({ action, block, classes, heading: Heading = "h2", stale }: {
  action?: ReactNode;
  block: { title: string; detail?: string } | null;
  classes: { root: string; title: string; detail: string; stale: string };
  heading?: "h1" | "h2";
  stale: string | null;
}) {
  return <>
    <BlockerAnnouncement text={blockerAnnouncement(block, stale)} />
    {block || stale ? <section aria-label="Blokkade" className={classes.root}>
      {block ? <Heading className={classes.title}>{block.title}</Heading> : null}
      {block?.detail ? <p className={classes.detail}>{block.detail}</p> : null}
      {stale ? <p className={classes.stale}>{stale}</p> : null}
      {action}
    </section> : null}
  </>;
}

/**
 * The one line under the bar that names what blocks (De plank). It never folds away: as long as something blocks or
 * the data is old, it stays. Without either it shows nothing, but its live region stays mounted, so a new blocker is
 * announced once and the same text on the next poll is not announced again. While a mounted screen claims the blocker
 * (`claimed`, its announcement) the visible line steps aside and the live region says what that screen says.
 */
export function BlockerLine({ claimed = null, freshness, onNavigate, signal }: {
  claimed?: string | null;
  freshness: Freshness;
  onNavigate: (route: DashboardRoute) => void;
  signal: SystemSignal;
}) {
  const block = currentBlocker(signal);
  const stale = staleText(freshness);
  const visible = claimed === null && Boolean(block || stale);
  const line = useRef<HTMLElement>(null);
  // The line is fixed under the bar and grows when its text wraps (a phone). Its height goes to the shell as
  // --rk-blocker-height, which shell.css adds to the page offset, so the line never covers the page.
  useLayoutEffect(() => {
    const element = line.current;
    const shell = element?.parentElement;
    if (!element || !shell) return;
    const write = () => shell.style.setProperty("--rk-blocker-height", `${element.offsetHeight}px`);
    write();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(write) : null;
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      shell.style.removeProperty("--rk-blocker-height");
    };
  }, [visible]);
  const announcement = claimed ?? blockerAnnouncement(block, stale);
  const follow = (click: MouseEvent<HTMLAnchorElement>) => {
    if (!block || click.defaultPrevented || click.button !== 0 || click.ctrlKey || click.metaKey || click.shiftKey || click.altKey) return;
    click.preventDefault();
    onNavigate(block.route);
  };
  return (
    <>
      <span className="sr-only" role="status">{announcement}</span>
      {visible ? (
        <section aria-label="Blokkade" className="rk-blocker" data-blocked={block ? "true" : "false"} ref={line}>
          {block ? <b className="rk-blocker__title">{block.title}</b> : null}
          {block?.detail ? <span className="rk-blocker__detail">{block.detail}</span> : null}
          {stale ? <span className="rk-blocker__stale">{stale}</span> : null}
          {block ? <a className="rk-blocker__follow" href={ROUTE_PATHS[block.route] + (signal.event ? blockerSuffix(signal) : "")} onClick={follow}>Blokkade bekijken</a> : null}
        </section>
      ) : null}
    </>
  );
}
