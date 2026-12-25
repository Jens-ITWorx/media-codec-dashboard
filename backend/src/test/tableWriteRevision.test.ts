import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { createTableWriteRevision } from "../db/tableWriteRevision";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

function fixture() {
  const database = createDatabaseConnection(":memory:");
  cleanup.push(() => database.close());
  database.exec("CREATE TABLE polled (id INTEGER PRIMARY KEY, status TEXT, checked_at TEXT, note TEXT)");
  database.prepare("INSERT INTO polled (id, status, checked_at, note) VALUES (1, 'queued', 'a', NULL)").run();
  return database;
}

describe("table write revision", () => {
  it("ignores updates that change only the named columns, and nothing else", () => {
    const database = fixture();
    const revision = createTableWriteRevision(database, "polled_revision", ["polled"], { ignoreUpdatesOf: { polled: ["checked_at"] } });
    const start = revision();
    database.prepare("UPDATE polled SET checked_at = 'b'").run();
    database.prepare("UPDATE polled SET status = status").run();
    expect(revision()).toBe(start);
    database.prepare("UPDATE polled SET checked_at = 'c', note = 'x'").run();
    const afterNote = revision();
    expect(afterNote).not.toBe(start);
    database.prepare("UPDATE polled SET note = NULL").run();
    expect(revision()).not.toBe(afterNote);
    const beforeInsert = revision();
    database.prepare("INSERT INTO polled (id, status) VALUES (2, 'queued')").run();
    expect(revision()).not.toBe(beforeInsert);
    const beforeDelete = revision();
    database.prepare("DELETE FROM polled WHERE id = 2").run();
    expect(revision()).not.toBe(beforeDelete);
  });

  it("ignores a column's new value while it stays NULL or stays set, not a change between the two", () => {
    const database = fixture();
    const revision = createTableWriteRevision(database, "nullness_revision", ["polled"], { ignoreNonNullChangesOf: { polled: ["note"] } });
    const start = revision();
    database.prepare("UPDATE polled SET note = NULL").run();
    expect(revision()).toBe(start);
    database.prepare("UPDATE polled SET note = 'set'").run();
    const set = revision();
    expect(set).not.toBe(start);
    database.prepare("UPDATE polled SET note = 'set again'").run();
    expect(revision()).toBe(set);
    database.prepare("UPDATE polled SET note = NULL").run();
    expect(revision()).not.toBe(set);
    const cleared = revision();
    database.prepare("UPDATE polled SET status = 'done'").run();
    expect(revision()).not.toBe(cleared);
  });

  it("counts every update without an ignore list", () => {
    const database = fixture();
    const revision = createTableWriteRevision(database, "every_update", ["polled"]);
    const start = revision();
    database.prepare("UPDATE polled SET checked_at = 'b'").run();
    expect(revision()).not.toBe(start);
  });

  it("refuses an ignore list for a table it does not watch or an unsafe column name", () => {
    const database = fixture();
    expect(() => createTableWriteRevision(database, "bad_table", ["polled"], { ignoreUpdatesOf: { other: ["x"] } })).toThrow();
    expect(() => createTableWriteRevision(database, "bad_column", ["polled"], { ignoreUpdatesOf: { polled: ["x; DROP"] } })).toThrow();
    expect(() => createTableWriteRevision(database, "bad_nullness", ["polled"], { ignoreNonNullChangesOf: { other: ["x"] } })).toThrow();
  });
});
