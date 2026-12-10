import { Film } from "lucide-react";

import { Artwork } from "../Artwork";
import "./regiekamer.css";

export type PosterSize = "thumb" | "grid" | "hero";

/**
 * Artwork in the 2:3 poster shape. A row thumbnail is decoration next to a title
 * that is already text; grid and hero posters name the title themselves and fall
 * back to that title as text when artwork is missing or fails to load. `titled` says
 * the title is text right next to the poster (a card with a title line): the poster is
 * then decoration too, and an empty one shows a quiet glyph instead of the title again.
 */
export function PosterThumb({ badge, size = "thumb", sizes, src, srcSet, title, titled = false }: { badge?: string; size?: PosterSize; sizes?: string; src: string | null; srcSet?: string; title: string; titled?: boolean }) {
  const decorative = size === "thumb" || titled;
  const placeholder = titled ? <Film aria-hidden="true" className="ds-icon ds-icon--lg" focusable="false" strokeWidth={1.75} /> : "";
  return (
    <span className={`ds-poster ds-poster--${size}${titled ? " ds-poster--titled" : ""}`}>
      <Artwork alt={decorative ? "" : title} fallback={decorative ? placeholder : title} sizes={sizes} src={src} srcSet={srcSet} />
      {badge ? <span className="ds-poster__badge">{badge}</span> : null}
    </span>
  );
}
