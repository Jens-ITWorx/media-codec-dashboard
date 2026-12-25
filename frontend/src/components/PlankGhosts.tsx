import "./LyingSpine.css";

/**
 * Verwerking while its data loads (audit of De plank): the lying spine as it will stand, an empty cover and band on
 * the shelf, with the six step bars under it. Decoration only, no words: the caller announces the loading once, and
 * a blocker stays above it in full.
 */
export function LyingGhost() {
  return (
    <div aria-hidden="true" className="pw-lying-ghost">
      <div className="pw-lying pw-lying--ghost">
        <div className="pw-lying__row">
          <span className="pw-lying__cover pw-lying__cover--ghost" />
          <span className="pw-lying__band" />
        </div>
      </div>
      <ol className="pw-steps pw-steps--ghost">
        {Array.from({ length: 6 }, (_, index) => <li className="pw-steps__step" key={index}><span className="pw-steps__ghost" /></li>)}
      </ol>
    </div>
  );
}
