// Shows the shape of a workspace while its code or data loads, so the page
// does not flash empty and then jump. The label stays available to assistive tech.
export function WorkspaceSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" className="workspace-skeleton">
      <p className="workspace-skeleton__status" role="status">{label}</p>
      <div aria-hidden="true" className="workspace-skeleton__bar workspace-skeleton__bar--title" />
      <div aria-hidden="true" className="workspace-skeleton__bar workspace-skeleton__bar--text" />
      <div aria-hidden="true" className="workspace-skeleton__grid">
        <div className="workspace-skeleton__block" />
        <div className="workspace-skeleton__block" />
        <div className="workspace-skeleton__block" />
      </div>
    </div>
  );
}
