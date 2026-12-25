import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionAccess } from "../components/SessionAccess";
import { setCsrfToken } from "../lib/auth";

const policy = { idleMs: 4 * 60 * 60 * 1000, rememberedIdleMs: 14 * 24 * 60 * 60 * 1000, rememberedMaxMs: 60 * 24 * 60 * 60 * 1000 };

/** The session read on mount answers with the policy; the sign-out answers with `signOut`. */
function server(signOut: () => Promise<Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => String(input) === "/api/auth/session"
    ? Promise.resolve({ ok: true, json: async () => ({ authenticated: true, csrfToken: "csrf", sessionPolicy: policy }) } as Response)
    : signOut());
}

afterEach(() => {
  cleanup();
  setCsrfToken(null);
  vi.restoreAllMocks();
});

describe("SessionAccess", () => {
  it("asks once more before signing out every device, then signs out with the CSRF token", async () => {
    setCsrfToken("csrf");
    const fetchMock = server(() => Promise.resolve({ ok: true, status: 204 } as Response));
    const signedOut = vi.fn();
    window.addEventListener("media-codec-signed-out-everywhere", signedOut);
    render(<SessionAccess />);
    expect(await screen.findByText(/binnen 14 dagen opent, hoogstens 60 dagen.*na 4 uur zonder gebruik/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Overal afmelden" }));
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(["/api/auth/session"]);
    fireEvent.click(screen.getByRole("button", { name: "Annuleren" }));
    expect(screen.getByRole("button", { name: "Overal afmelden" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Overal afmelden" }));
    fireEvent.click(screen.getByRole("button", { name: "Ja, overal afmelden" }));
    await vi.waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls.find(([input]) => String(input) === "/api/auth/logout-all")!;
    expect(String(url)).toBe("/api/auth/logout-all");
    expect(new Headers(init!.headers).get("x-csrf-token")).toBe("csrf");
    window.removeEventListener("media-codec-signed-out-everywhere", signedOut);
  });

  it("keeps the session and says so when the server refuses", async () => {
    server(() => Promise.resolve({ ok: false, status: 503 } as Response));
    render(<SessionAccess />);
    fireEvent.click(screen.getByRole("button", { name: "Overal afmelden" }));
    fireEvent.click(screen.getByRole("button", { name: "Ja, overal afmelden" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Afmelden op alle apparaten is niet gelukt");
    expect(screen.getByRole("button", { name: "Overal afmelden" })).toBeEnabled();
  });

  it("never reports success when this device's own session had already expired", async () => {
    server(() => Promise.resolve({ ok: false, status: 401 } as Response));
    const signedOut = vi.fn();
    const expired = vi.fn();
    window.addEventListener("media-codec-signed-out-everywhere", signedOut);
    window.addEventListener("media-codec-auth-expired", expired);
    render(<SessionAccess />);
    fireEvent.click(screen.getByRole("button", { name: "Overal afmelden" }));
    fireEvent.click(screen.getByRole("button", { name: "Ja, overal afmelden" }));
    await vi.waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
    expect(signedOut).not.toHaveBeenCalled();
    window.removeEventListener("media-codec-signed-out-everywhere", signedOut);
    window.removeEventListener("media-codec-auth-expired", expired);
  });
});
