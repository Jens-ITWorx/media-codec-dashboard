import { expect, it, vi } from "vitest";

import * as statisticsSnapshotModule from "../services/statisticsSnapshotService";

it("keeps statistics-worker temporary SQLite state in memory", () => {
  const configure = (statisticsSnapshotModule as typeof statisticsSnapshotModule & {
    configureStatisticsWorkerDatabase?: (database: { pragma: (value: string) => unknown }) => void;
  }).configureStatisticsWorkerDatabase;
  expect(configure).toBeTypeOf("function");

  const pragma = vi.fn();
  configure!({ pragma });

  expect(pragma.mock.calls).toEqual([
    ["busy_timeout = 5000"],
    ["temp_store = MEMORY"],
  ]);
});
