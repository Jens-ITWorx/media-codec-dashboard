import { useEffect, type MouseEvent, type RefObject } from "react";
import { Film, History, House, ListVideo, Settings, ShieldCheck, type LucideIcon } from "lucide-react";

import { PRIMARY_DESTINATIONS } from "../lib/routeConfig";
import { isResultsRoute } from "../lib/navigation";
import type { DashboardRoute } from "../lib/types";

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

export function SettingsIcon({ className }: IconProps) {
  return <Settings aria-hidden="true" className={className} focusable="false" />;
}

// Lucide, the system icon set; the nav CSS keeps size and stroke.
const ICONS: Record<string, LucideIcon> = {
  overview: House,
  films: Film,
  quality: ShieldCheck,
  processing: ListVideo,
  statistics: History,
  settings: Settings,
};

type NavigationProps = {
  navCounts: Partial<Record<DashboardRoute, string>>;
  onFollowRoute: (event: MouseEvent<HTMLAnchorElement>, destination: DashboardRoute) => void;
  route: DashboardRoute;
  routeHref: (destination: DashboardRoute) => string;
};

function isDestinationActive(route: DashboardRoute, destination: DashboardRoute): boolean {
  return route === destination
    // Series and Grootste besparing (/priorities) are views of Bibliotheek (Afwerking slice 2).
    || (destination === "films" && (route === "series" || route === "priorities"))
    || (destination === "statistics" && isResultsRoute(route));
}

export function PrimaryNavigation({ navCounts, onFollowRoute, route, routeHref }: NavigationProps) {
  // One landmark for both layouts: CSS shows it in the top bar on wide screens
  // and as the bottom bar on phones. Instellingen is the gear in the top bar.
  return (
    <nav className="rk-nav" aria-label="Hoofdnavigatie">
      {PRIMARY_DESTINATIONS.filter((item) => item.route !== "settings").map((item) => {
        const Icon = ICONS[item.route]!;
        const active = isDestinationActive(route, item.route);
        return (
          <a
            aria-current={active ? "page" : undefined}
            aria-label={navAccessibleName(item)}
            className={`rk-nav__link${active ? " rk-nav__link--active" : ""}`}
            href={routeHref(item.route)}
            key={item.route}
            onClick={(event) => onFollowRoute(event, item.route)}
            title={item.description}
          >
            <Icon aria-hidden="true" className="rk-nav__icon" focusable="false" />
            <span className="rk-nav__label">{item.label}</span>
            <span aria-hidden="true" className="rk-nav__short">{item.shortLabel}</span>
            {item.route === "quality" && navCounts[item.route] ? <span className="rk-nav__badge" title="Bronbeslissingen die aandacht vragen">{navCounts[item.route]}</span> : null}
          </a>
        );
      })}
    </nav>
  );
}

export function GlobalSearch({
  inputRef,
  onChange,
  onScopeChange,
  onSubmit,
  scope,
  value,
}: {
  inputRef: RefObject<HTMLInputElement>;
  onChange: (value: string) => void;
  onScopeChange: (scope: "all" | "films" | "series") => void;
  onSubmit: () => void;
  scope: "all" | "films" | "series";
  value: string;
}) {
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [inputRef]);

  return (
    <form className="rk-search" onSubmit={(event) => { event.preventDefault(); onSubmit(); }} role="search">
      <SearchIcon className="rk-search__icon" />
      <select aria-label="Zoeken in" value={scope} onChange={(event) => onScopeChange(event.target.value as "all" | "films" | "series")}>
        <option value="all">Alle media</option>
        <option value="films">Films</option>
        <option value="series">Series</option>
      </select>
      <input ref={inputRef} aria-keyshortcuts="Control+K Meta+K" aria-label="Zoek in de mediabibliotheek" title="Zoeken (Ctrl of Command + K)" onChange={(event) => onChange(event.target.value)} placeholder="Zoeken" type="search" value={value} />
      <button type="submit" aria-label="Zoekopdracht uitvoeren"><span className="rk-search__submit-label">Zoeken</span><span aria-hidden="true" className="rk-search__submit-icon">→</span></button>
    </form>
  );
}
