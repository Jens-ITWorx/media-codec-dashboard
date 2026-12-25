import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SourceUpgradeAction } from "../components/SourceUpgradeAction";
import { apiFetch } from "../lib/auth";
import type { QualityAuditItem } from "../lib/types";

vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const item = { id: "report-1", collectionKind: "movie" } as unknown as QualityAuditItem;

it("asks for confirmation, then refreshes the signal after the search started", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response({ detail: "Radarr zoekt." }, 202));
  const onMutated = vi.fn();
  render(<SourceUpgradeAction item={item} onMutated={onMutated} />);
  fireEvent.click(screen.getByRole("button", { name: /Zoek betere bron/ }));
  expect(apiFetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Bevestig en zoek" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Radarr zoekt.");
  expect(vi.mocked(apiFetch).mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ reportItemId: "report-1", confirm: "SEARCH" }) });
  expect(onMutated).toHaveBeenCalledTimes(1);
});

it("does not refresh the signal when the search could not start", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response({ error: "Radarr onbereikbaar" }, 502));
  const onMutated = vi.fn();
  render(<SourceUpgradeAction item={item} onMutated={onMutated} />);
  fireEvent.click(screen.getByRole("button", { name: /Zoek betere bron/ }));
  fireEvent.click(screen.getByRole("button", { name: "Bevestig en zoek" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Radarr onbereikbaar");
  expect(onMutated).not.toHaveBeenCalled();
});
