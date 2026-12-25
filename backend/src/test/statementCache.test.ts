import { describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { createStatementCache } from "../db/statementCache";

describe("statement cache", () => {
  it("prepares each SQL text once and stays within its limit", () => {
    const db = createDatabaseConnection(":memory:");
    db.exec("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1), (2), (3);");
    const prepared = createStatementCache(db, 2);
    const first = prepared("SELECT n FROM t WHERE n = ?");
    expect(prepared("SELECT n FROM t WHERE n = ?")).toBe(first);
    expect(first.get(2)).toEqual({ n: 2 });
    prepared("SELECT COUNT(*) AS c FROM t");
    prepared("SELECT MAX(n) AS m FROM t");
    expect(prepared("SELECT n FROM t WHERE n = ?")).not.toBe(first);
    expect((prepared("SELECT COUNT(*) AS c FROM t").get() as { c: number }).c).toBe(3);
  });
});
