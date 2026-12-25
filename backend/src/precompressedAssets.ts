import type { RequestHandler } from "express";
import { existsSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { acceptsEncoding } from "./jsonCompression";

/**
 * Serves the .br or .gz copy that the frontend build writes next to each hashed script, stylesheet and SVG
 * (frontend/vite.config.ts, precompressAssets), when the browser accepts it. Brotli first, then gzip, else the plain
 * file through express.static. Only plain hashed names under /assets: no path can leave the folder.
 *
 * The compressed copies are listed once: the build output never changes while the server runs, and a lookup per
 * request name would let anonymous requests for invented names grow a cache.
 */
export function createPrecompressedAssetsMiddleware(frontendDistPath: string): RequestHandler {
  const assets = join(frontendDistPath, "assets");
  const compressed = new Set(existsSync(assets) ? readdirSync(assets).filter((name) => /\.(?:br|gz)$/.test(name)) : []);
  return (req, res, next) => {
    const match = /^\/assets\/([\w.-]+\.(?:js|css|svg))$/.exec(req.path);
    if ((req.method !== "GET" && req.method !== "HEAD") || !match || match[1]!.startsWith(".")) {
      next();
      return;
    }
    const name = match[1]!;
    const header = req.header("accept-encoding");
    const coding = acceptsEncoding(header, "br") && compressed.has(`${name}.br`) ? "br"
      : acceptsEncoding(header, "gzip") && compressed.has(`${name}.gz`) ? "gzip" : null;
    res.vary("Accept-Encoding");
    if (!coding) {
      next();
      return;
    }
    res.type(extname(name));
    res.setHeader("Content-Encoding", coding);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    // `root` keeps the dotfile check on the asset name only, not on folders above the build output.
    res.sendFile(`${name}.${coding === "br" ? "br" : "gz"}`, { root: assets }, (error) => {
      if (!error || res.headersSent) return;
      // Fall back to the plain file without the headers of the compressed copy.
      res.removeHeader("Content-Encoding");
      res.removeHeader("Content-Type");
      res.removeHeader("Cache-Control");
      next();
    });
  };
}
