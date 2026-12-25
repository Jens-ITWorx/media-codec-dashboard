import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createRadarrClient } from "../integrations/radarrClient";
import { createSonarrClient } from "../integrations/sonarrClient";
import { createTdarrClient } from "../integrations/tdarrClient";
import { probeArr } from "../services/integrationStatusService";

// Real servers: fetch would send the API key along to the address a redirect names.
describe("API keys and redirects", () => {
  const servers: Server[] = [];
  let elsewhere: IncomingHttpHeaders[] = [];
  let baseUrl = "";

  async function listen(handler: RequestListener): Promise<string> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  beforeEach(async () => {
    elsewhere = [];
    const target = await listen((req, res) => {
      elsewhere.push(req.headers);
      res.setHeader("content-type", "application/json").end("[]");
    });
    baseUrl = await listen((req, res) => { res.writeHead(307, { location: `${target}${req.url}` }).end(); });
  });
  afterEach(async () => {
    for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  });

  const refused = (service: string) =>
    `${service} verwijst door naar een ander adres; de API-sleutel gaat daar niet naartoe. Stel het uiteindelijke adres in (let op http of https en het pad).`;

  it.each([
    ["Sonarr", "the library", () => createSonarrClient({ baseUrl, apiKey: "test-key" }).listMedia()],
    ["Sonarr", "a search", () => createSonarrClient({ baseUrl, apiKey: "test-key" }).searchMedia("12")],
    ["Radarr", "the library", () => createRadarrClient({ baseUrl, apiKey: "test-key" }).listMedia()],
    ["Radarr", "a search", () => createRadarrClient({ baseUrl, apiKey: "test-key" }).searchMedia("12")],
    ["Tdarr", "a read", () => createTdarrClient({ baseUrl, apiKey: "test-key", pathMappings: [] }).setNodePaused!("node", true)],
    ["Deze verbinding", "the connection test", () => probeArr(baseUrl, "test-key")],
  ])("%s: %s stops at a redirect and says so", async (service, _what, call) => {
    await expect(call()).rejects.toThrow(refused(service));
    expect(elsewhere).toEqual([]);
  });
});
