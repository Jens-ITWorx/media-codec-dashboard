import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RouteHeader } from "../components/RouteHeader";
import { formatFreshness } from "../lib/formatters";
import type { DashboardSyncState } from "../lib/types";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// 15 November 2026, 14:32 in Brussels (UTC+1).
const NOW = new Date("2026-11-15T13:32:00.000Z");

describe("formatFreshness", () => {
  it("says how long ago, in Dutch, without a date on the same Brussels day", () => {
    expect(formatFreshness("2026-11-15T13:31:40.000Z", NOW).label).toBe("Bijgewerkt zojuist");
    expect(formatFreshness("2026-11-15T13:29:00.000Z", NOW).label).toBe("Bijgewerkt 3 min geleden");
    expect(formatFreshness("2026-11-15T11:30:00.000Z", NOW).label).toBe("Bijgewerkt 2 u geleden");
  });

  it("adds the date when the moment was not today in Brussels", () => {
    // 23:30 on 14 November in Brussels: yesterday, although only 15 hours ago.
    expect(formatFreshness("2026-11-14T22:30:00.000Z", NOW).label).toBe("Bijgewerkt 15 u geleden · 14 nov");
    expect(formatFreshness("2026-11-12T09:00:00.000Z", NOW).label).toBe("Bijgewerkt 3 dagen geleden · 12 nov");
    expect(formatFreshness("2026-11-14T13:00:00.000Z", NOW).label).toBe("Bijgewerkt 1 dag geleden · 14 nov");
  });

  it("gives the full nl-BE date and 24-hour time in Brussels as the title", () => {
    expect(formatFreshness("2026-11-15T13:29:05.000Z", NOW).title).toBe("15 november 2026 om 14:29:05");
  });

  it("treats a moment slightly in the future (clock skew) as just now, and keeps the waiting text", () => {
    expect(formatFreshness("2026-11-15T13:33:00.000Z", NOW).label).toBe("Bijgewerkt zojuist");
    expect(formatFreshness(null, NOW)).toEqual({ label: "Wacht op eerste synchronisatie", title: undefined });
  });
});

const syncState = { status: "idle", lastSuccessfulUpdateAt: "2026-11-15T13:31:50.000Z" } as unknown as DashboardSyncState;

describe("RouteHeader freshness", () => {
  it("shows the age with the full date-time as title and updates it while the page stays open", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    render(
      <RouteHeader
        displayFetchedAt={null}
        displaySummary={undefined}
        displaySyncState={syncState}
        displayWarnings={[]}
        error={null}
        isHydrating={false}
        isRefreshing={false}
        mediaExportUrl={null}
        onRefresh={() => undefined}
        overviewPhysicalTotal={0}
        platformHealth="ready"
        route="films"
      />,
    );
    const stamp = screen.getByText("Bijgewerkt zojuist");
    expect(stamp.tagName).toBe("TIME");
    expect(stamp).toHaveAttribute("dateTime", "2026-11-15T13:31:50.000Z");
    expect(stamp).toHaveAttribute("title", "15 november 2026 om 14:31:50");
    act(() => { vi.advanceTimersByTime(4 * 60_000); });
    expect(screen.getByText("Bijgewerkt 4 min geleden")).toBeInTheDocument();
  });
});
