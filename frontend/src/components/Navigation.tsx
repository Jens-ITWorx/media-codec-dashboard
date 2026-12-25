import type { MouseEvent, ReactNode, RefObject } from "react";

import { PRIMARY_DESTINATIONS } from "../lib/routeConfig";
import { isResultsRoute } from "../lib/navigation";
import type { DashboardRoute } from "../lib/types";
import { DialogDrawer } from "./DialogDrawer";

// WCAG 2.5.3: the accessible name must contain the visible phone tab label.
function navAccessibleName(item: { accessibleLabel?: string; label: string; shortLabel?: string }): string {
  const name = item.accessibleLabel ?? item.label;
  return item.shortLabel && !name.includes(item.shortLabel) ? `${name} (${item.shortLabel})` : name;
}

export type IconProps = { className?: string };

export function SearchIcon({ className }: IconProps) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}

type NavigationProps = {
  navCounts?: Partial<Record<DashboardRoute, string>>;
  onFollowRoute: (event: MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) => void;
  route: DashboardRoute;
  routeHref: (destination: DashboardRoute) => string;
};

export function isDestinationActive(route: DashboardRoute, destination: DashboardRoute): boolean {
  return route === destination
    // Bibliotheek opens on Films (/movies) in Hybride v3; Series, Grootste besparing and De wand (/bibliotheek) are its views.
    || (destination === "films" && (route === "library" || route === "series" || route === "priorities"))
    || (destination === "statistics" && isResultsRoute(route));
}

export function PrimaryNavigation({ navCounts = {}, onFollowRoute, route, routeHref }: NavigationProps) {
  // One landmark for both layouts: CSS shows it in the top bar on wide screens
  // and as the bottom bar on phones. Words only (De plank); Instellingen is a link at the end of the bar.
  return (
    <nav className="rk-nav" aria-label="Hoofdnavigatie">
      {PRIMARY_DESTINATIONS.filter((item) => item.route !== "settings").map((item) => {
        const active = isDestinationActive(route, item.route);
        return (
          <a
            aria-current={active ? "page" : undefined}
            aria-label={navAccessibleName(item)}
            className="rk-nav__link"
            href={routeHref(item.route)}
            key={item.route}
            onClick={(event) => onFollowRoute(event, item.route)}
            title={item.description}
          >
            <span className="rk-nav__label">{item.label}</span>
            <span aria-hidden="true" className="rk-nav__short">{item.shortLabel}</span>
            {item.route === "quality" && navCounts[item.route] ? <span className="rk-nav__badge" title="Bronbeslissingen die aandacht vragen">{navCounts[item.route]}</span> : null}
          </a>
        );
      })}
    </nav>
  );
}

type SearchScope = "all" | "films" | "series";

/** The search control of the bar: one word that opens the search dialog, also under / and Ctrl or Cmd+K. */
export function SearchControl({ buttonRef, onOpen }: { buttonRef: RefObject<HTMLButtonElement>; onOpen: () => void }) {
  return (
    <button aria-haspopup="dialog" aria-keyshortcuts="/ Control+K Meta+K" className="rk-search" onClick={onOpen} ref={buttonRef} title="Zoeken (/ of Ctrl + K)" type="button">
      <SearchIcon className="rk-search__icon" />
      <span className="rk-search__label">Zoeken</span>
      <kbd aria-hidden="true" className="rk-search__kbd">Ctrl K</kbd>
    </button>
  );
}

/**
 * The search dialog (De plank): the field, where to search, and the results App puts under it. Escape, Sluiten and a
 * tap beside it close it; focus then returns to what opened it.
 */
export function SearchDialog({
  children,
  onChange,
  onClose,
  onScopeChange,
  onSubmit,
  open,
  returnFocusRef,
  scope,
  value,
}: {
  children?: ReactNode;
  onChange: (value: string) => void;
  onClose: () => void;
  onScopeChange: (scope: SearchScope) => void;
  onSubmit: () => void;
  open: boolean;
  returnFocusRef: RefObject<HTMLElement>;
  scope: SearchScope;
  value: string;
}) {
  return (
    <DialogDrawer className="rk-search-dialog" id="library-search" labelledBy="library-search-title" onClose={onClose} open={open} returnFocusRef={returnFocusRef}>
      <header className="rk-search-dialog__head">
        <h2 id="library-search-title">Zoeken in je bibliotheek</h2>
        <button onClick={onClose} type="button">Sluiten</button>
      </header>
      <form className="rk-search-dialog__form" onSubmit={(event) => { event.preventDefault(); onSubmit(); }} role="search">
        <input aria-label="Zoek in de mediabibliotheek" autoComplete="off" data-dialog-initial-focus onChange={(event) => onChange(event.target.value)} placeholder="Zoek een film of serie" type="search" value={value} />
        <select aria-label="Zoeken in" onChange={(event) => onScopeChange(event.target.value as SearchScope)} value={scope}>
          <option value="all">Alle media</option>
          <option value="films">Films</option>
          <option value="series">Series</option>
        </select>
        <button type="submit">Zoeken</button>
      </form>
      {children}
    </DialogDrawer>
  );
}
