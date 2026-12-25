// @ts-expect-error Vitest executes this source-contract test in Node.
import { readFileSync } from "node:fs";
// @ts-expect-error Vitest executes this source-contract test in Node.
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

declare const process: { cwd(): string };

const appSource = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8");
const settingsSource = readFileSync(resolve(process.cwd(), "src/components/SettingsWorkspace.tsx"), "utf8");

describe("settings route decomposition contract", () => {
  it("keeps the complete settings workspace behind a route-level lazy boundary", () => {
    expect(appSource).toContain('const SettingsWorkspace = lazy(() => import("./components/SettingsWorkspace")');
    expect(appSource).not.toContain('from "./components/SettingsTaskNavigation"');
    expect(appSource).not.toContain('from "./components/WorkspacePreferences"');
    expect(appSource).not.toContain('import("./components/IntegrationDiagnostics")');
    expect(appSource).not.toContain('import("./components/OperationsConsole")');
  });

  it("keeps secondary diagnostics lazy inside the settings workspace", () => {
    expect(settingsSource).toContain('import("./IntegrationDiagnostics")');
    expect(settingsSource).toContain('import("./OperationsConsole")');
    expect(settingsSource).toContain('from "./SettingsTaskNavigation"');
    expect(settingsSource).toContain('from "./WorkspacePreferences"');
  });

  it("does not mount advanced operations until the operator opens that settings section", () => {
    expect(settingsSource).toContain('operationsOpen && ["operations", "notifications"].includes(activeSection) ? (');
    expect(settingsSource).toContain("onOpenOperations={() => setOperationsOpen(true)}");
    expect(settingsSource).toContain('id="operations"');
    // The console and the automation settings are never imported eagerly, and the console is rendered in one place only.
    expect(settingsSource).not.toMatch(/import\s*\{[^}]*\}\s*from\s*"\.\/(?:OperationsConsole|AutomationAdministration|IntegrationDiagnostics)"/);
    expect(settingsSource.match(/<OperationsConsole /g)).toHaveLength(1);
    expect(settingsSource).toMatch(/operationsOpen && \["operations", "notifications"\]\.includes\(activeSection\) \? \(\s*<Suspense fallback=\{<SettingsChunkFallback label="[^"]*" \/>\}>\s*<OperationsConsole \/>/);
    // Opening is the operator's doing: the initial state follows the anchor and nothing else sets it to true.
    expect(settingsSource).toContain('useState(() => ["operations", "notifications"].includes(readSection()))');
    expect(settingsSource.match(/setOperationsOpen\(true\)/g)).toHaveLength(2);
  });

  it("keeps the automation settings behind their own group", () => {
    expect(settingsSource).toContain('import("./AutomationAdministration")');
    expect(settingsSource).toMatch(/activeSection === "automation" \? <Suspense fallback=\{<SettingsChunkFallback label="[^"]*" \/>\}><AutomationAdministration \/><\/Suspense> : null/);
    expect(settingsSource).toMatch(/\{activeSection === "integrations" \? <IntegrationDiagnostics \/> : null\}/);
  });

  it("keeps the seven settings anchors, so old links and bookmarks still land on their part", () => {
    expect(settingsSource).toContain('["devices", "automation", "preferences", "integrations", "source-monitoring", "notifications", "operations"].includes(mappedSection)');
    const navigationSource = readFileSync(resolve(process.cwd(), "src/components/SettingsTaskNavigation.tsx"), "utf8");
    expect([...navigationSource.matchAll(/href:\s*"(#[\w-]+)"/g)].map((match) => match[1])).toEqual(["#devices", "#automation", "#preferences", "#integrations", "#source-monitoring", "#notifications", "#operations"]);
    expect([...navigationSource.matchAll(/label:\s*"([^"]+)"/g)].map((match) => match[1])).toEqual(["Apparaten", "Automatisering", "Weergave", "Verbindingen", "Imports", "Meldingen", "Beheer en herstel"]);
  });
});
