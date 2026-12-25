import type { DashboardRoute } from "./types";

type RouteRequest = {
  error: string | null;
  loading: boolean;
  refreshing: boolean;
  refresh: () => void | Promise<unknown>;
};

type DataRequest = RouteRequest & { data: unknown };
type LibraryRequest = DataRequest & { previousData: unknown };

/**
 * The loading, error and refresh state of the open route. "Vernieuwen" refreshes the route's own data and, on every
 * route, the sources of the signal the strip, the sentence and Te doen show (`signal`: quality, live, source problems).
 */
export function getAppRouteState(route: DashboardRoute, requests: Parameters<typeof getOwnRouteState>[1] & {
  signal: { refresh: () => Promise<unknown> };
}, hasSettingsData: boolean): RouteRequest & { hasData: boolean } {
  const own = getOwnRouteState(route, requests, hasSettingsData);
  return { ...own, refresh: async () => { await Promise.all([own.refresh(), requests.signal.refresh()]); } };
}

function getOwnRouteState(route: DashboardRoute, requests: {
  codecLab: DataRequest;
  films: LibraryRequest;
  ledger: DataRequest;
  priorities: LibraryRequest;
  quality: DataRequest;
  qualityControl: DataRequest;
  series: LibraryRequest;
  settings: RouteRequest;
  statistics: DataRequest;
}, hasSettingsData: boolean): RouteRequest & { hasData: boolean } {
  switch (route) {
    case "films":
    case "priorities":
    case "series": {
      const request = requests[route];
      // Previous search results stay visible while the active search is loading.
      return { ...request, hasData: (request.data ?? request.previousData) !== null };
    }
    case "codecLab":
    case "quality":
    case "statistics":
      return { ...requests[route], hasData: requests[route].data !== null };
    case "processing":
      return { ...requests.qualityControl, hasData: requests.qualityControl.data !== null };
    // De wand reads and retries its own data; the header refreshes the shell and the signal meanwhile.
    case "library":
    case "settings":
      return { ...requests.settings, hasData: hasSettingsData };
    case "ledger":
      return {
        ...requests.ledger,
        error: requests.ledger.error ?? requests.settings.error,
        hasData: requests.ledger.data !== null,
      };
    case "overview":
      return {
        error: requests.qualityControl.error ?? requests.settings.error,
        loading: requests.qualityControl.loading || requests.settings.loading,
        refreshing: requests.qualityControl.refreshing || requests.settings.refreshing,
        refresh: async () => { await Promise.all([requests.qualityControl.refresh(), requests.settings.refresh()]); },
        hasData: requests.qualityControl.data !== null,
      };
  }
}
