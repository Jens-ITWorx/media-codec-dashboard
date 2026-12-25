import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { entrySpine, libraryShelves, shelfRange } from "../lib/libraryRegiePresentation";
import type { DashboardStatus } from "../lib/types";
import { Shelf } from "./ui";

type ShelfEntry = { bytes?: number | null; codec?: string; id: number | string; imageUrl?: string | null; status: DashboardStatus; title: string };

/** The frame of a shelf pads its spines by --ds-space-2 on both sides and keeps a pixel of slack (shelf.css, Shelf). */
const FRAME_INSET = 17;

/** The room for spines on one shelf. Until the row is measured (or where nothing is laid out), the window is the best guess. */
function widthOf(element: HTMLElement | null): number {
  return Math.max(0, (element?.clientWidth || window.innerWidth) - FRAME_INSET);
}

/**
 * The titles of a library page on shelves. How many fit on a shelf follows the measured width; every page of the
 * server is chunked on its own, so loading more adds shelves. Each shelf has its own scale and says its range.
 */
export function LibraryShelves<T extends ShelfEntry>({ items, onSelect, per = "film", pick, selectedId }: {
  items: T[];
  /** A spine was chosen (click or arrow key), or let go (null: Escape or a second click). */
  onSelect: (item: T | null) => void;
  /** What one spine is, for the range under a shelf ("71 GB tot 23,9 GB per film"). */
  per?: string;
  /** The block with the chosen title: it stands in the flow right under the shelf of the chosen spine (or under the
      last shelf when that title is not on the page), so it never covers the shelves below it. */
  pick?: ReactNode;
  selectedId: number | string | null;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const measure = () => setWidth(widthOf(root));
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    if (root) observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const spines = useMemo(() => items.map(entrySpine), [items]);
  const shelves = useMemo(() => libraryShelves(spines, width || widthOf(null)), [spines, width]);
  const byKey = useMemo(() => new Map(items.map((item) => [String(item.id), item])), [items]);
  const selectedKey = selectedId === null ? null : String(selectedId);
  const found = shelves.findIndex((shelf) => shelf.some((spine) => spine.key === selectedKey));
  const pickAt = found === -1 ? shelves.length - 1 : found;

  return (
    <div className="bib-shelves" ref={rootRef}>
      {shelves.map((shelf, index) => {
        const range = shelfRange(shelf, per);
        const number = index + 1;
        // A shelf is known by its first title: loading more never changes the shelves before it.
        return (
          <Fragment key={shelf[0]!.key}>
            <div className="bib-shelf">
              <Shelf
                items={shelf}
                label={`Plank ${number}: ${range}`}
                onSelect={(spineKey) => onSelect(spineKey === null ? null : byKey.get(spineKey) ?? null)}
                selectedKey={selectedKey}
                size="library"
              />
              <p aria-hidden="true" className="bib-shelf__range">{range}</p>
            </div>
            {index === pickAt ? pick : null}
          </Fragment>
        );
      })}
    </div>
  );
}
