import { useState, type ReactNode } from "react";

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
