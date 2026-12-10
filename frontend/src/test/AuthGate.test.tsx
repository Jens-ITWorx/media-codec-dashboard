import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthGate } from "../components/AuthGate";
import { apiFetch, setCsrfToken } from "../lib/auth";

afterEach(() => {
  cleanup();
  setCsrfToken(null);
  vi.restoreAllMocks();
});

describe("AuthGate", () => {
  it("shows a safe timeout message and offers session recovery", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("De server antwoordde niet binnen 45 seconden."));
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    expect(await screen.findByRole("alert")).toHaveTextContent("De verbinding met de server is verlopen");
    expect(screen.getByRole("button", { name: "Sessie opnieuw controleren" })).toBeEnabled();
    expect(screen.queryByText("Dashboard content")).not.toBeInTheDocument();
  });

  it("keeps pending sign-in single and supports token visibility without persistence", async () => {
    let resolveLogin!: (response: Response) => void;
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveLogin = resolve; }));
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    const input = await screen.findByLabelText("Toegangstoken");
    expect(input).toBeRequired();
    fireEvent.change(input, { target: { value: "test-only-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Toegangstoken tonen" }));
    expect(input).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Toegangstoken verbergen" }));
    expect(input).toHaveAttribute("type", "password");
    fireEvent.submit(screen.getByRole("form", { name: "Welkom terug" }));
    expect(screen.getByRole("button", { name: "Aanmelden…" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("form", { name: "Welkom terug" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    resolveLogin({ ok: false, status: 503 } as Response);
    expect(await screen.findByRole("alert")).toHaveTextContent("De server kan je momenteel niet aanmelden");
    expect(screen.getByRole("button", { name: "Aanmelden" })).toBeEnabled();
  });

  it("renders the app immediately for an active session", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response);
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    expect(await screen.findByText("Dashboard content")).not.toBeNull();
    // The phone layout shows only the icon: it must read as "log out", not "open".
    const logout = screen.getByRole("button", { name: "Afmelden" });
    expect(logout.textContent).not.toContain("↗");
    expect(logout.querySelector(".auth-logout__icon svg")).not.toBeNull();
  });

  it("exchanges the access token without storing it in browser storage", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response);
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    expect(await screen.findByRole("heading", { name: "Welkom terug" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));
    await screen.findByText("Dashboard content");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("recovers from a sign-in network failure without leaving the form busy", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockRejectedValueOnce(new Error("offline"));

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    await screen.findByRole("heading", { name: "Welkom terug" });
    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Verbinding met de server mislukt");
    expect(screen.getByRole("button", { name: "Aanmelden" })).toBeEnabled();
  });

  it.each([
    ["network failure", () => Promise.reject(new Error("offline"))],
    ["server failure", () => Promise.resolve({ ok: false, status: 503 } as Response)],
  ])("preserves the active client session when logout has a %s", async (_label, logoutResult) => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response)
      .mockImplementationOnce(logoutResult);

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    await screen.findByText("Dashboard content");
    fireEvent.click(screen.getByRole("button", { name: /Afmelden/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("dashboardsessie blijft actief");
    expect(screen.getByText("Dashboard content")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Afmelden/i })).toBeEnabled();
  });

  it("treats a logout 401 as an already-absent server session", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response)
      .mockResolvedValueOnce({ ok: false, status: 401 } as Response);

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    await screen.findByText("Dashboard content");
    fireEvent.click(screen.getByRole("button", { name: /Afmelden/i }));

    expect(await screen.findByRole("heading", { name: "Welkom terug" })).toBeInTheDocument();
    expect(screen.queryByText("Dashboard content")).not.toBeInTheDocument();
  });

  it("offers a real session retry after a network failure and recovers on success", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "retry-csrf" }) } as Response);

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    expect(await screen.findByRole("alert")).toHaveTextContent("Verbinding met de server mislukt");
    fireEvent.click(screen.getByRole("button", { name: "Sessie opnieuw controleren" }));

    expect(await screen.findByText("Dashboard content")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, "Het toegangstoken is ongeldig"],
    [403, "Het toegangstoken is ongeldig"],
    [503, "De server kan je momenteel niet aanmelden"],
  ])("classifies login HTTP %i without exposing server details", async (status, message) => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockResolvedValueOnce({ ok: false, status } as Response);

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    await screen.findByRole("heading", { name: "Welkom terug" });
    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText("Dashboard content")).not.toBeInTheDocument();
  });

  it("shows a separate server message when the initial session check returns 5xx", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: false, status: 503 } as Response);

    render(<AuthGate><p>Dashboard content</p></AuthGate>);

    expect(await screen.findByRole("alert")).toHaveTextContent("De server kan je sessie momenteel niet controleren");
    expect(screen.getByRole("button", { name: "Sessie opnieuw controleren" })).toBeEnabled();
  });

  it("hides expired sessions, clears stale CSRF, and restores access after relogin", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "initial-csrf" }) } as Response)
      .mockResolvedValueOnce({ ok: false, status: 401 } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "relogin-csrf" }) } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200 } as Response);

    render(
      <AuthGate>
        <p>Dashboard content</p>
        <button onClick={() => void apiFetch("/api/platform/overview")} type="button">Refresh dashboard</button>
        <button onClick={() => void apiFetch("/api/platform/action", { method: "POST" })} type="button">Save dashboard action</button>
      </AuthGate>,
    );

    expect(await screen.findByText("Dashboard content")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh dashboard" }));

    expect(await screen.findByRole("heading", { name: "Welkom terug" })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Je sessie is verlopen");
    expect(screen.queryByText("Dashboard content")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));

    expect(await screen.findByText("Dashboard content")).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(new Headers(fetchMock.mock.calls[2]?.[1]?.headers).get("x-csrf-token")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Save dashboard action" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(new Headers(fetchMock.mock.calls[3]?.[1]?.headers).get("x-csrf-token")).toBe("relogin-csrf");
  });
});
