export type ArtworkVariant = "card" | "detail" | "thumb";

/** Widths the artwork proxy really serves (backend/src/routes/artwork.ts): thumb is w185, card is w342. */
const POSTER_CANDIDATES: Array<[ArtworkVariant, number]> = [["thumb", 185], ["card", 342]];

/** The poster in both small proxied sizes as a `srcset`, so the browser picks by cell width and pixel density. */
export function toArtworkProxySrcSet(url: string | null | undefined): string | undefined {
  if (!url) {
    return undefined;
  }

  return POSTER_CANDIDATES.map(([variant, width]) => `${toArtworkProxyUrl(url, variant)} ${width}w`).join(", ");
}

export function toArtworkProxyUrl(url: string | null | undefined, variant: ArtworkVariant): string | null {
  if (!url) {
    return null;
  }

  const searchParams = new URLSearchParams({
    variant,
    url,
  });

  return `/api/artwork?${searchParams.toString()}`;
}
