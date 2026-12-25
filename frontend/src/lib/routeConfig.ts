import type { DashboardRoute } from "./types";
import { ROUTE_PATHS } from "./navigation";

export type RoutePageCopy = {
  description: string;
  heading: string;
  kicker: string;
  shortHeading?: string;
  /** The tab of a screen with tabs that this route opens; the browser tab names it before the page. */
  tab?: string;
};

export const ROUTE_PAGE_COPY: Record<DashboardRoute, RoutePageCopy> = {
  overview: {
    description: "Zie in één oogopslag wat loopt, wat wacht en wat jouw aandacht nodig heeft.",
    heading: "Overzicht",
    kicker: "Dagelijkse mediastatus",
  },
  library: {
    description: "De hele bibliotheek op planken van 1 TB: de dikte is de grootte, het kapje toont wat nog niet in AV1 staat.",
    heading: "Bibliotheek",
    kicker: "De wand",
    shortHeading: "Bibliotheek",
  },
  series: {
    description: "Serie-inventaris per titel, met een feitelijke codecverdeling zonder automatische omzettingsgoedkeuring.",
    heading: "Series",
    kicker: "Seriebibliotheek",
  },
  films: {
    description: "Filmbibliotheek met directe codeccontrole per bestand en een ruime detailweergave voor praktische beoordeling.",
    heading: "Films",
    kicker: "Filmcollectie",
  },
  priorities: {
    description: "Niet-AV1 en onbekende codecs gerangschikt op opslagkans. De bronbeoordeling bepaalt of omzetting verantwoord is.",
    // A view of Bibliotheek since Afwerking slice 2; the route stays /priorities.
    heading: "Grootste besparing",
    kicker: "Bibliotheek",
    shortHeading: "Grootste besparing",
  },
  quality: {
    description: "Beoordeel welke bronnen betrouwbaar zijn, welke handmatige controle nodig hebben en waar een betere download zinvol kan zijn.",
    heading: "Kwaliteit",
    kicker: "Alleen-lezen bronaudit",
    shortHeading: "Kwaliteit",
  },
  processing: {
    description: "Zet alleen kwaliteitsgoedgekeurde bronnen in Tdarr en volg elke encode tot en met objectieve vergelijking en streamcontrole.",
    heading: "Verwerking",
    kicker: "Tdarr-besturing en verificatie",
    shortHeading: "Verwerking",
  },
  // Inzichten is the landing tab of Resultaten.
  statistics: {
    description: "Ontdek codecdekking, opslag, bronkwaliteit en het werkelijk gemeten rendement van de volledige kwaliteitsworkflow.",
    heading: "Resultaten",
    kicker: "Wat heeft het opgeleverd",
    shortHeading: "Resultaten",
    tab: "Inzichten",
  },
  ledger: {
    description: "Zie per bestand of het origineel is, of het is omgezet en vanuit welke codec, en zo niet, waarom niet.",
    heading: "Resultaten",
    kicker: "Wat is er met elk bestand gebeurd",
    shortHeading: "Resultaten",
    tab: "Geschiedenis",
  },
  codecLab: {
    description: "Bekijk geïmporteerde codec-experimenten en hun meetgegevens.",
    heading: "Resultaten",
    kicker: "Codec-onderzoek",
    shortHeading: "Resultaten",
    tab: "Codec Lab",
  },
  settings: {
    description: "Operationeel overzicht van bronstatus, uitvoerritme en instellingen van de continu actieve service.",
    heading: "Instellingen",
    kicker: "Platformbeheer",
  },
};

export type PrimaryDestination = {
  accessibleLabel?: string;
  description: string;
  label: string;
  route: DashboardRoute;
  // Bottom tab label on phones (~50px wide); the full label stays the accessible name.
  shortLabel: string;
};

/** The six destinations an operator needs for the daily workflow. */
export const PRIMARY_DESTINATIONS: readonly PrimaryDestination[] = [
  { description: "Wat vraagt nu aandacht?", label: "Overzicht", route: "overview", shortLabel: "Overzicht" },
  { description: "Films en series in één bibliotheek", label: "Bibliotheek", route: "films", shortLabel: "Bibliotheek" },
  // Hybride v3: the order of all three mockups, the daily path first (what runs), then the evidence behind it.
  { description: "Veilige Tdarr-verwerking", label: "Verwerking", route: "processing", shortLabel: "Verwerking" },
  { description: "Bronbewijs en beslissingen", label: "Kwaliteit", route: "quality", shortLabel: "Kwaliteit" },
  { description: "Wat het heeft opgeleverd, per bestand en in cijfers", label: "Resultaten", route: "statistics", shortLabel: "Resultaten" },
  { description: "Bronnen, integraties en voorkeuren", label: "Instellingen", route: "settings", shortLabel: "Instellingen" },
];

export function getPageCopy(route: DashboardRoute): RoutePageCopy {
  return ROUTE_PAGE_COPY[route];
}

export { ROUTE_PATHS };
