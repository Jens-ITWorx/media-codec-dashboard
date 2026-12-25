import { useEffect, useRef, useState } from "react";

import { useMotionAllowed } from "./useMotionAllowed";

/**
 * A figure that counts up to its value once, when it first appears (Hybride v3). Later changes show at once: a
 * figure that moves on every poll would read as uncertain. Without motion the value is shown as it is.
 * The counting value is decoration; the caller keeps the real value available to assistive technology.
 */
export function useCountUp(value: number, duration = 900): number {
  const motion = useMotionAllowed();
  const [shown, setShown] = useState(value);
  const played = useRef(false);
  useEffect(() => {
    if (played.current || !motion || typeof requestAnimationFrame !== "function" || !Number.isFinite(value) || value <= 0) {
      setShown(value);
      return undefined;
    }
    played.current = true;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setShown(value * (1 - (1 - t) ** 3));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [duration, motion, value]);
  return shown;
}
