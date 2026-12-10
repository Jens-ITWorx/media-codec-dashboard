import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AutomationSettings } from "../components/AutomationSettings";
import { updateTdarrAutomation } from "../lib/api";
import type { LiveOperations } from "../lib/types";

vi.mock("../lib/api", () => ({ updateTdarrAutomation: vi.fn() }));

type TdarrAutomation = NonNullable<NonNullable<LiveOperations["tdarr"]>["automation"]>;

const automation: TdarrAutomation = {
  enabled: true,
  status: "idle",
  intervalMs: 60_000,
  batchSize: 10,
  maxActive: 10,
  active: 2,
  pendingReady: 12,
  blockedItems: 0,
  lastRunAt: "2026-09-12T08:00:00.000Z",
  lastSubmitted: 3,
  lastBatchId: "batch-1",
  lastError: null,
  settings: {
    enabled: true,
    batchSize: 10,
    maxActive: 10,
    perCollectionLimit: 2,
    maintenanceStart: null,
    maintenanceEnd: null,
    updatedAt: null,
  },
};

function openSettings() {
  render(<AutomationSettings automation={automation} />);
  fireEvent.click(screen.getByText("Automatische verwerking instellen"));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AutomationSettings", () => {
  it.each([
    ["Voorzichtig", 1, 1, 1],
    ["Gebalanceerd", 4, 10, 2],
    ["Snel", 8, 20, 4],
  ])("previews the %s bounded profile before saving", (label, batchSize, maxActive, perCollectionLimit) => {
    openSettings();

    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${label}`) }));
    expect(screen.getByText(new RegExp(`${label} klaargezet`))).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Aangepast/ }));
    expect(screen.getByLabelText("Per batch")).toHaveValue(batchSize);
    expect(screen.getByLabelText("Maximaal tegelijk")).toHaveValue(maxActive);
    expect(screen.getByLabelText("Max. per serie/film")).toHaveValue(perCollectionLimit);
    expect(updateTdarrAutomation).not.toHaveBeenCalled();
  });

  it("keeps enablement and the maintenance window independent from capacity presets", () => {
    const scheduledAutomation: TdarrAutomation = {
      ...automation,
      enabled: false,
      settings: {
        ...automation.settings!,
        enabled: false,
        maintenanceStart: "22:00",
        maintenanceEnd: "06:00",
      },
    };

    render(<AutomationSettings automation={scheduledAutomation} />);
    fireEvent.click(screen.getByText("Automatische verwerking instellen"));
    fireEvent.click(screen.getByRole("button", { name: /^Gebalanceerd/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Aangepast/ }));

    expect(screen.getByRole("checkbox", { name: "Automatisch actief" })).not.toBeChecked();
    expect(screen.getByLabelText("Start tijdvenster")).toHaveValue("22:00");
    expect(screen.getByLabelText("Einde tijdvenster")).toHaveValue("06:00");
    expect(screen.getByLabelText("Per batch")).toHaveValue(4);
    expect(screen.getByLabelText("Maximaal tegelijk")).toHaveValue(10);
    expect(screen.getByLabelText("Max. per serie/film")).toHaveValue(2);
  });

  it("opens custom settings, keeps the draft through polling props, and saves it", async () => {
    openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Aangepast/ }));

    fireEvent.change(screen.getByLabelText("Per batch"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Maximaal tegelijk"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Start tijdvenster"), { target: { value: "22:00" } });
    fireEvent.change(screen.getByLabelText("Einde tijdvenster"), { target: { value: "06:00" } });

    expect(screen.getByRole("button", { name: /^Aangepast/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Per batch")).toHaveValue(5);
    expect(screen.getByLabelText("Maximaal tegelijk")).toHaveValue(7);
    expect(screen.getByLabelText("Start tijdvenster")).toHaveValue("22:00");
    expect(screen.getByLabelText("Einde tijdvenster")).toHaveValue("06:00");

    vi.mocked(updateTdarrAutomation).mockResolvedValue({
      ...automation,
      batchSize: 5,
      maxActive: 7,
      settings: {
        ...automation.settings!,
        batchSize: 5,
        maxActive: 7,
        maintenanceStart: "22:00",
        maintenanceEnd: "06:00",
        updatedAt: "2026-09-12T08:02:00.000Z",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Instellingen opslaan" }));

    await waitFor(() => expect(updateTdarrAutomation).toHaveBeenCalledWith(expect.objectContaining({
      batchSize: 5,
      maxActive: 7,
      maintenanceStart: "22:00",
      maintenanceEnd: "06:00",
    })));
    expect(await screen.findByText(/Instellingen opgeslagen/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Aangepast/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("exposes the server-aligned numeric bounds in the advanced form", () => {
    openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Aangepast/ }));

    expect(screen.getByLabelText("Per batch")).toHaveAttribute("min", "1");
    expect(screen.getByLabelText("Per batch")).toHaveAttribute("max", "50");
    expect(screen.getByLabelText("Maximaal tegelijk")).toHaveAttribute("min", "1");
    expect(screen.getByLabelText("Maximaal tegelijk")).toHaveAttribute("max", "200");
    expect(screen.getByLabelText("Max. per serie/film")).toHaveAttribute("min", "1");
    expect(screen.getByLabelText("Max. per serie/film")).toHaveAttribute("max", "10");
  });
});
