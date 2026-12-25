/**
 * The mark: three cases on a shelf, each thinner than the one before and the last one green. That is what the dashboard
 * does to a file. The top bar, the sign-in case and the icon of the browser tab (public/media-codec-dashboard-icon.svg)
 * all draw this one shape.
 */
export function BrandMark({ height = 20 }: { height?: number }) {
  return (
    <svg aria-hidden="true" className="brand-mark" height={height} viewBox="0 0 26 24" width={(height * 26) / 24}>
      <path d="M0 0h11v24H0zM14 0h6v24h-6z" fill="currentColor" />
      <path d="M23 0h3v24h-3z" style={{ fill: "var(--brand-accent, var(--ds-accent))" }} />
    </svg>
  );
}
