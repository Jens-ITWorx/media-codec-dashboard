import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthGate } from "../components/AuthGate";
import { apiFetch, setCsrfToken } from "../lib/auth";

afterEach(() => {
  cleanup();
  setCsrfToken(null);
  vi.restoreAllMocks();
});

/** What the dashboard would do once it mounts: ask the platform and show a title with its poster. */
function Library() {
  useEffect(() => {
    void fetch("/api/platform/overview");
    void fetch("/api/artwork?variant=thumb&url=poster");
  }, []);
  return <><h2>Dune</h2><img alt="Dune" src="/api/artwork?variant=thumb&url=poster" /></>;
}

const requested = (spy: { mock: { calls: unknown[][] } }): string[] => spy.mock.calls.map(([input]) => String(input));

describe("AuthGate sign-in screen (De plank)", () => {
  it.each([
    ["no session", () => Promise.resolve({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)],
    ["an unreachable server", () => Promise.reject(new Error("offline"))],
  ])("shows no title, poster or library request before a valid session, with %s", async (_label, session) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementationOnce(session);
    const { container } = render(<AuthGate><Library /></AuthGate>);
    expect(await screen.findByRole("heading", { level: 1, name: "Aanmelden" })).toBeInTheDocument();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // Only the session check went out: nothing to the platform and no artwork.
    expect(requested(fetchMock)).toEqual(["/api/auth/session"]);
    expect(requested(fetchMock).some((url) => /\/api\/(?:artwork|platform)/.test(url))).toBe(false);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("Dune")).toBeNull();
    // No illustration with its own controls any more.
    expect(screen.queryByRole("region", { name: "Ontdek de mediaworkflow" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Animatie/ })).toBeNull();

    // The spines around the form carry no title and stay hidden from assistive technology.
    const rows = [...container.querySelectorAll(".auth-gate__spines")];
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row).toHaveAttribute("aria-hidden", "true");
      expect(row.textContent).toBe("");
    }
    // Fixed, neutral sizes: the same markup every time, no data behind it.
    const spines = [...container.querySelectorAll<HTMLElement>(".auth-gate__spine")];
    expect(spines.length).toBeGreaterThanOrEqual(120);
    expect(spines.every((spine) => /^\d+px$/.test(spine.style.width))).toBe(true);
    const drawn = spines.map((spine) => spine.getAttribute("style"));
    cleanup();
    fetchMock.mockImplementationOnce(session);
    const again = render(<AuthGate><Library /></AuthGate>);
    await screen.findByRole("heading", { level: 1, name: "Aanmelden" });
    expect([...again.container.querySelectorAll(".auth-gate__spine")].map((spine) => spine.getAttribute("style"))).toEqual(drawn);
  });

  it("stands the form on the shelf between the spines, as the one case that faces the visitor", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response);
    render(<AuthGate><Library /></AuthGate>);
    const form = await screen.findByRole("form", { name: "Aanmelden" });
    expect(form.closest("[aria-hidden]")).toBeNull();
    expect(form.previousElementSibling).toHaveClass("auth-gate__spines");
    expect(form.nextElementSibling).toHaveClass("auth-gate__spines");
    // The case carries the same mark as the top bar.
    expect(form.querySelector("svg.brand-mark")).not.toBeNull();
    expect(form).toHaveTextContent("Media Codec");
  });

  it("draws nothing but the check while the session is being checked", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise<Response>(() => undefined));
    const { container } = render(<AuthGate><Library /></AuthGate>);
    expect(screen.getByRole("status")).toHaveTextContent("Sessie controleren…");
    expect(container.querySelector("img")).toBeNull();
    expect(requested(fetchMock)).toEqual(["/api/auth/session"]);
  });

  it("keeps a message of its own for an expired session, a wrong token and an unreachable server", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockResolvedValueOnce({ ok: false, status: 401 } as Response);
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    const unreachable = (await screen.findByRole("alert")).textContent;
    fireEvent.click(screen.getByRole("button", { name: "Sessie opnieuw controleren" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "test-only-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));
    const wrongToken = (await screen.findByRole("alert")).textContent;

    act(() => { window.dispatchEvent(new Event("media-codec-auth-expired")); });
    const expired = screen.getByRole("alert").textContent;

    expect(unreachable).toContain("Verbinding met de server mislukt");
    expect(wrongToken).toContain("Het toegangstoken is ongeldig");
    expect(expired).toContain("Je sessie is verlopen");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["40", "Te veel pogingen met een verkeerd token. Probeer het over 40 seconden opnieuw."],
    ["1", "Te veel pogingen met een verkeerd token. Probeer het over 1 seconde opnieuw."],
    [null, "Te veel pogingen met een verkeerd token. Probeer het over een minuut opnieuw."],
  ])("says how long to wait after too many attempts (Retry-After %s)", async (retryAfter, message) => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Too many login attempts" }), { status: 429, headers: retryAfter ? { "retry-after": retryAfter } : {} }));
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    fireEvent.change(await screen.findByLabelText("Toegangstoken"), { target: { value: "test-only-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    // The token stays, so the next try after the wait is one click.
    expect(screen.getByLabelText("Toegangstoken")).toHaveValue("test-only-token");
    expect(screen.getByRole("button", { name: "Aanmelden" })).toBeEnabled();
  });

  it("shows and hides the token with a button that says what it does", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response);
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    const input = await screen.findByLabelText("Toegangstoken");
    expect(input).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByRole("button", { name: "Toegangstoken tonen" }));
    expect(input).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Toegangstoken verbergen" })).toHaveTextContent("Verbergen");
    fireEvent.click(screen.getByRole("button", { name: "Toegangstoken verbergen" }));
    expect(input).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Toegangstoken tonen" })).toHaveTextContent("Tonen");
  });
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
    fireEvent.submit(screen.getByRole("form", { name: "Aanmelden" }));
    expect(screen.getByRole("button", { name: "Aanmelden…" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("form", { name: "Aanmelden" }));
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
    expect(await screen.findByRole("heading", { name: "Aanmelden" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));
    await screen.findByText("Dashboard content");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("remembers this device by default and sends that choice with the token", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response);
    const { unmount } = render(<AuthGate><p>Dashboard content</p></AuthGate>);
    const remember = await screen.findByRole("checkbox", { name: /Dit apparaat onthouden/ });
    expect(remember).toBeChecked();
    // A password manager stores the token under a fixed account name; the field itself is not shown.
    expect(document.querySelector('input[autocomplete="username"]')).toHaveAttribute("hidden");
    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));
    await screen.findByText("Dashboard content");
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toEqual({ token: "operator-secret", remember: true });
    unmount();

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Dit apparaat onthouden/ }));
    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));
    await screen.findByText("Dashboard content");
    expect(JSON.parse(String(fetchMock.mock.calls[3]![1]!.body))).toEqual({ token: "operator-secret", remember: false });
  });

  it("names the durations the server applies, and hides the choice when remembering is off", async () => {
    const policy = { idleMs: 4 * 60 * 60 * 1000, rememberedIdleMs: 14 * 24 * 60 * 60 * 1000, rememberedMaxMs: 60 * 24 * 60 * 60 * 1000 };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null, sessionPolicy: policy }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null, sessionPolicy: { ...policy, rememberedIdleMs: 0, rememberedMaxMs: 0 } }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response);
    const { unmount } = render(<AuthGate><p>Dashboard content</p></AuthGate>);
    const remember = await screen.findByRole("checkbox", { name: /Dit apparaat onthouden/ });
    expect(remember.closest("label")).toHaveTextContent("14 dagen aangemeld blijven");
    fireEvent.click(remember);
    expect(remember.closest("label")).toHaveTextContent("afmelden na 4 uur zonder gebruik");
    unmount();

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    await screen.findByRole("heading", { name: "Aanmelden" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.change(screen.getByLabelText("Toegangstoken"), { target: { value: "operator-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanmelden" }));
    await screen.findByText("Dashboard content");
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]!.body))).toEqual({ token: "operator-secret", remember: false });
  });

  it("returns to the sign-in screen with a calm note after signing out everywhere", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf" }) } as Response);
    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    await screen.findByText("Dashboard content");
    act(() => { window.dispatchEvent(new Event("media-codec-signed-out-everywhere")); });
    expect(await screen.findByRole("heading", { name: "Aanmelden" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Je bent op alle apparaten afgemeld.");
  });

  it("recovers from a sign-in network failure without leaving the form busy", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ authenticated: false, csrfToken: null }) } as Response)
      .mockRejectedValueOnce(new Error("offline"));

    render(<AuthGate><p>Dashboard content</p></AuthGate>);
    await screen.findByRole("heading", { name: "Aanmelden" });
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

    expect(await screen.findByRole("heading", { name: "Aanmelden" })).toBeInTheDocument();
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
    await screen.findByRole("heading", { name: "Aanmelden" });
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

    expect(await screen.findByRole("heading", { name: "Aanmelden" })).toBeInTheDocument();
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
