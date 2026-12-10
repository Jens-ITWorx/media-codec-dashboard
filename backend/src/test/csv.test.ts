import { describe, expect, it } from "vitest";

import { escapeCsvCell } from "../domain/csv";

describe("escapeCsvCell", () => {
  it.each(["=1+1", "+cmd", "-2+3", "@SUM(A1:A2)", "\t=1+1", "\r=1+1", "  =1+1"])(
    "neutralizes spreadsheet formula prefix %j",
    (value) => {
      expect(escapeCsvCell(value)).toContain("'");
      expect(escapeCsvCell(value)).not.toBe(value);
    },
  );

  it("keeps numeric values numeric and still applies CSV quoting", () => {
    expect(escapeCsvCell(-42)).toBe("-42");
    expect(escapeCsvCell('safe, "quoted"')).toBe('"safe, ""quoted"""');
  });
});
