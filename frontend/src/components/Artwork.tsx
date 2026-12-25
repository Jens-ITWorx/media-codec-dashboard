import { useState, type ReactNode } from "react";

import { toArtworkProxyUrl } from "../lib/artwork";

type ArtworkProps = {
  alt?: string;
  /** Shown when there is no image; hidden from assistive technology when `alt` is empty. */
  fallback: ReactNode;
  /** How wide the image is drawn; only meaningful together with `srcSet`. */
  sizes?: string;
  src: string | null;
  /** Other sizes of the same image; `src` stays the fallback. */
  srcSet?: string;
};

export function Artwork({ alt = "", fallback, sizes, src, srcSet }: ArtworkProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (src && failedSrc !== src) {
    return <img alt={alt} loading="lazy" onError={() => setFailedSrc(src)} sizes={srcSet ? sizes : undefined} src={src} srcSet={srcSet} />;
  }

  return <span aria-hidden={alt ? undefined : "true"}>{fallback}</span>;
}

/**
 * The poster in a detail hero: the small card size (w342 is sharp at 116-150 px, also on a 2x screen), over a quiet
 * placeholder with the title. While the image loads, and when it fails or is missing, the title stands there: never
 * an empty box.
 */
export function DetailPoster({ className = "detail-poster", title, url }: { className?: string; title: string; url: string | null | undefined }) {
  return (
    <div className={className} aria-hidden="true">
      <span className="detail-poster__title">{title}</span>
      <Artwork fallback="" src={toArtworkProxyUrl(url, "card")} />
    </div>
  );
}
