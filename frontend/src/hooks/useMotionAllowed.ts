import { useEffect, useState } from "react";

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

/** Motion is allowed unless Weergave says "uit", or, without an own choice, the system asks for reduced motion. */
export function readMotionAllowed(): boolean {
  const motion = document.documentElement.dataset.motion;
  if (motion === "reduced") return false;
  if (motion === "full") return true;
  return !(typeof window.matchMedia === "function" && window.matchMedia(REDUCE_QUERY).matches);
}

export function useMotionAllowed(): boolean {
  const [allowed, setAllowed] = useState(readMotionAllowed);
  useEffect(() => {
    const update = () => setAllowed(readMotionAllowed());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    const media = typeof window.matchMedia === "function" ? window.matchMedia(REDUCE_QUERY) : null;
    media?.addEventListener?.("change", update);
    update();
    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", update);
    };
  }, []);
  return allowed;
}
