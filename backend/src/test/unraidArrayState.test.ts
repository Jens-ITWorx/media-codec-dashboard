import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createArrayStateReader, parseArrayState, readArrayState } from "../services/unraidArrayState";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** The live Tower layout: parity in slot 0, data disks 1..14, empty slots, parity2 (29) deliberately unassigned. */
function liveSample(overrides: Record<string, string> = {}, header: Record<string, string> = {}) {
  const lines: string[] = [];
  const top = { mdState: "STARTED", mdNumDisabled: "1", mdNumInvalid: "1", mdNumMissing: "0", mdResyncAction: "check P", ...header };
  for (const [key, value] of Object.entries(top)) lines.push(`${key}=${value}`);
  for (let slot = 0; slot <= 29; slot += 1) {
    const assigned = slot <= 14;
    const fields: Record<string, string> = slot === 29
      ? { diskName: "", diskState: "4", rdevStatus: "DISK_NP_DSBL", rdevName: "" }
      : assigned
        ? { diskName: slot === 0 ? "" : `md${slot}p1`, diskState: "7", rdevStatus: "DISK_OK", rdevName: `sd${String.fromCharCode(97 + slot)}` }
        : { diskName: "", diskState: "0", rdevStatus: "DISK_NP", rdevName: "" };
    for (const [key, value] of Object.entries(fields)) lines.push(`${key}.${slot}=${overrides[`${key}.${slot}`] ?? value}`);
  }
  return `${lines.join("\n")}\n`;
}

describe("Unraid array state from /proc/mdstat", () => {
  it("reads the live sample as data-healthy although parity2 is unassigned and the counters say 1", () => {
    expect(parseArrayState(liveSample())).toEqual({ known: true, dataHealthy: true, problems: [] });
  });

  it("is not data-healthy when an assigned data disk is disabled, even while emulated", () => {
    expect(parseArrayState(liveSample({ "rdevStatus.7": "DISK_DSBL", "diskState.7": "6" })))
      .toEqual({ known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] });
  });

  it("is not data-healthy when a data disk is missing", () => {
    expect(parseArrayState(liveSample({ "rdevStatus.3": "DISK_NP_MISSING", "diskState.3": "4" })))
      .toEqual({ known: true, dataHealthy: false, problems: [{ slot: 3, disk: "disk3", status: "DISK_NP_MISSING" }] });
  });

  it("flags a data disk in an otherwise empty slot range that is assigned but not DISK_OK", () => {
    expect(parseArrayState(liveSample({ "rdevStatus.20": "DISK_INVALID", "diskState.20": "4" })).problems)
      .toEqual([{ slot: 20, disk: "disk20", status: "DISK_INVALID" }]);
  });

  it("ignores both parity slots", () => {
    expect(parseArrayState(liveSample({ "rdevStatus.0": "DISK_DSBL", "diskState.0": "6" }))).toEqual({ known: true, dataHealthy: true, problems: [] });
  });

  it("is not data-healthy when the array is not started", () => {
    expect(parseArrayState(liveSample({}, { mdState: "STOPPED" }))).toEqual({ known: true, dataHealthy: false, problems: [] });
  });

  it("is unknown without an mdState line (not Unraid, or garbage)", () => {
    expect(parseArrayState("garbage\n\u0000\u0001 not = mdstat")).toEqual({ known: false, dataHealthy: true, problems: [] });
    expect(parseArrayState("")).toEqual({ known: false, dataHealthy: true, problems: [] });
    expect(parseArrayState("Personalities : [raid1]\nmd0 : active raid1 sda1[0] sdb1[1]\n")).toEqual({ known: false, dataHealthy: true, problems: [] });
  });

  it("reads from an injectable path and is unknown when the file does not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcd-mdstat-")); dirs.push(dir);
    const path = join(dir, "mdstat");
    expect(readArrayState(path)).toEqual({ known: false, dataHealthy: true, problems: [] });
    writeFileSync(path, liveSample({ "rdevStatus.7": "DISK_DSBL" }));
    expect(readArrayState(path)).toEqual({ known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] });
  });

  it("warns once when the file exists but cannot be read, and stays unknown (never blocks)", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcd-mdstat-")); dirs.push(dir);
    // A directory in place of the file: reading fails with EISDIR, not ENOENT.
    const warn = vi.fn();
    const read = createArrayStateReader({ path: dir, warn });
    expect(read()).toEqual({ known: false, dataHealthy: true, problems: [] });
    expect(read()).toEqual({ known: false, dataHealthy: true, problems: [] });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toContain("EISDIR");
  });

  it("stays silent when the file does not exist (not Unraid)", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcd-mdstat-")); dirs.push(dir);
    const warn = vi.fn();
    const read = createArrayStateReader({ path: join(dir, "absent"), warn });
    expect(read()).toEqual({ known: false, dataHealthy: true, problems: [] });
    expect(warn).not.toHaveBeenCalled();
  });
});
