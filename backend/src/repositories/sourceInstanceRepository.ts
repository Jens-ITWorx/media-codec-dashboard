import type { ArrInstanceConfig } from "../config";
import type { DatabaseConnection } from "../db/connection";
import type { MediaSource } from "./mediaRepository";

export type SourceInstanceDefinition = Pick<ArrInstanceConfig, "id" | "label"> & {
  source: MediaSource;
};

export type SourceInstanceRecord = {
  source: MediaSource;
  instanceId: string;
  label: string;
  configured: boolean;
  createdAt: string;
  updatedAt: string;
};

type SourceInstanceRow = {
  source: MediaSource;
  instance_id: string;
  label: string;
  configured: number;
  created_at: string;
  updated_at: string;
};

function mapRow(row: SourceInstanceRow): SourceInstanceRecord {
  return {
    source: row.source,
    instanceId: row.instance_id,
    label: row.label,
    configured: row.configured === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toSourceInstanceDefinitions(input: {
  radarrInstances: ArrInstanceConfig[];
  sonarrInstances: ArrInstanceConfig[];
}): SourceInstanceDefinition[] {
  return [
    ...input.radarrInstances.map((instance) => ({
      source: "radarr" as const,
      id: instance.id,
      label: instance.label,
    })),
    ...input.sonarrInstances.map((instance) => ({
      source: "sonarr" as const,
      id: instance.id,
      label: instance.label,
    })),
  ].sort((left, right) => (
    left.source.localeCompare(right.source)
    || left.id.localeCompare(right.id)
  ));
}

export function createSourceInstanceRepository(database: DatabaseConnection) {
  const markUnconfiguredStatement = database.prepare(`
    UPDATE source_instances
    SET configured = 0,
        updated_at = @updatedAt
    WHERE configured <> 0
  `);
  const upsertStatement = database.prepare(`
    INSERT INTO source_instances (
      source,
      instance_id,
      label,
      configured,
      created_at,
      updated_at
    ) VALUES (
      @source,
      @instanceId,
      @label,
      1,
      @updatedAt,
      @updatedAt
    )
    ON CONFLICT(source, instance_id) DO UPDATE SET
      label = excluded.label,
      configured = 1,
      updated_at = excluded.updated_at
  `);
  const reconcileTransaction = database.transaction((
    definitions: SourceInstanceDefinition[],
    updatedAt: string,
  ) => {
    markUnconfiguredStatement.run({ updatedAt });

    for (const definition of definitions) {
      upsertStatement.run({
        source: definition.source,
        instanceId: definition.id,
        label: definition.label,
        updatedAt,
      });
    }
  });

  return {
    reconcile(
      definitions: SourceInstanceDefinition[],
      updatedAt = new Date().toISOString(),
    ): void {
      const uniqueKeys = new Set<string>();

      for (const definition of definitions) {
        const key = `${definition.source}:${definition.id}`;
        if (uniqueKeys.has(key)) {
          throw new Error(`Duplicate configured source instance: ${key}`);
        }
        uniqueKeys.add(key);
      }

      reconcileTransaction(
        [...definitions].sort((left, right) => (
          left.source.localeCompare(right.source)
          || left.id.localeCompare(right.id)
        )),
        updatedAt,
      );
    },

    list(): SourceInstanceRecord[] {
      return (database.prepare(`
        SELECT
          source,
          instance_id,
          label,
          configured,
          created_at,
          updated_at
        FROM source_instances
        ORDER BY source ASC, instance_id ASC
      `).all() as SourceInstanceRow[]).map(mapRow);
    },
  };
}
