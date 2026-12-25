import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Sparkline } from "../components/ui/Sparkline";

describe("Sparkline (Hybride v3 hero)", () => {
  afterEach(cleanup);

  it("draws a quiet baseline until there are four readings, so two polls are not shown as a trend", () => {
    const { container } = render(<Sparkline samples={[180, 190, 200]} />);
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector(".ds-spark--empty")).toHaveAttribute("aria-hidden", "true");
  });

  it("draws a smooth curve through the readings, hidden from assistive technology", () => {
    const { container } = render(<Sparkline samples={[180, 190, 200, 195, 205]} />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    const line = container.querySelector(".ds-spark__line")?.getAttribute("d") ?? "";
    expect(line.startsWith("M0.0 ")).toBe(true);
    expect(line.match(/ C/g)).toHaveLength(4);
  });

  it("does not blow a small change up into a peak: the scale spans at least a quarter of the highest reading", () => {
    const { container } = render(<Sparkline samples={[200, 201, 200, 201]} />);
    const d = container.querySelector(".ds-spark__line")?.getAttribute("d") ?? "";
    const ys = d.replace(/^M/, "").split(" C").map((segment) => Number(segment.trim().split(" ").at(-1)));
    expect(ys).toHaveLength(4);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1);
  });

  it("gives every line its own gradient, so two meters on one page do not share a fill", () => {
    const { container } = render(<><Sparkline samples={[1, 2, 3, 4]} /><Sparkline samples={[4, 3, 2, 1]} /></>);
    const ids = [...container.querySelectorAll("linearGradient")].map((gradient) => gradient.id);
    expect(new Set(ids).size).toBe(2);
  });
});
