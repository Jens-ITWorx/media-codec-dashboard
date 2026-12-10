import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const artworkSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" role="img" aria-label="Vaste acceptance artwork"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#173e4b"/><stop offset="1" stop-color="#192039"/></linearGradient></defs><rect width="960" height="540" fill="url(#g)"/><circle cx="720" cy="150" r="88" fill="#b5e1d0" opacity=".78"/><path d="M0 430 270 230l178 135 160-112 352 287H0Z" fill="#0c202b"/><path d="m390 430 175-168 175 168" fill="none" stroke="#6fb2a1" stroke-width="8" opacity=".8"/></svg>`;

function fixtureApi() {
  return {
    name: "loopback-acceptance-api-fixtures",
    configureServer(server: import("vite").ViteDevServer) {
      server.middlewares.use((request, response, next) => {
        const rawUrl = request.url ?? "/";
        if (!rawUrl.startsWith("/api/") && rawUrl !== "/api") {
          next();
          return;
        }

        const url = new URL(rawUrl, "http://127.0.0.1");
        if (request.method !== "GET") {
          response.writeHead(405, { Allow: "GET", "Content-Type": "application/json; charset=utf-8" });
          response.end(JSON.stringify({ error: "Acceptance fixtures are read-only." }));
          return;
        }

        if (url.pathname === "/api/artwork") {
          response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "image/svg+xml; charset=utf-8" });
          response.end(artworkSvg);
          return;
        }

        const ledgerMatch = /^\/api\/platform\/ledger\/(\d+)\/evidence$/.exec(url.pathname);
        if (ledgerMatch) {
          if (ledgerMatch[1] === "403") {
            response.writeHead(403, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
            response.end(JSON.stringify({ error: "Fixture permission denied." }));
            return;
          }
          const mediaId = Number(ledgerMatch[1]);
          response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
          response.end(JSON.stringify({ mediaId, currentRunId: null, attempts: [], page: { offset: Number(url.searchParams.get("offset") ?? 0), total: 0, hasMore: false } }));
          return;
        }

        response.writeHead(404, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ error: "No such local acceptance fixture." }));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), fixtureApi()],
  server: {
    host: "127.0.0.1",
    port: 5175,
    strictPort: true,
  },
  preview: { host: "127.0.0.1", port: 5175, strictPort: true },
});
