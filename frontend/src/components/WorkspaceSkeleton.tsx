import { LyingGhost } from "./PlankGhosts";
import { ShelfGhost } from "./ui";

// Shows the shape of a workspace while its code or data loads, so the page
// does not flash empty and then jump. The label stays available to assistive tech.
// Kwaliteit stands on a shelf and Verwerking on the lying spine (De plank): their
// loading shape is a quiet version of that page, not boxes that predict nothing.
export function WorkspaceSkeleton({ label, shape }: { label: string; shape?: "shelf" | "lying" }) {
  return (
    <div aria-busy="true" className="workspace-skeleton">
      <p className="workspace-skeleton__status" role="status">{label}</p>
      <div aria-hidden="true" className="workspace-skeleton__bar workspace-skeleton__bar--title" />
      {shape === "shelf" ? <ShelfGhost /> : shape === "lying" ? <LyingGhost /> : <>
        <div aria-hidden="true" className="workspace-skeleton__bar workspace-skeleton__bar--text" />
        <div aria-hidden="true" className="workspace-skeleton__rows">
          {Array.from({ length: 8 }, (_, index) => <div className="workspace-skeleton__row" key={index} />)}
        </div>
      </>}
    </div>
  );
}
