import type { DatabaseConnection } from "../db/connection";
import type { SessionStore } from "../security";

export function createSqliteSessionStore(database: DatabaseConnection): SessionStore {
  const getStatement = database.prepare(`SELECT expires_at AS expiresAt, token_fingerprint AS tokenFingerprint, absolute_expires_at AS absoluteExpiresAt,
    idle_ttl_ms AS idleTtlMs FROM auth_sessions WHERE id_hash = ?`);
  const setStatement = database.prepare(`INSERT INTO auth_sessions (id_hash, token_fingerprint, expires_at, absolute_expires_at, idle_ttl_ms) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id_hash) DO UPDATE SET token_fingerprint = excluded.token_fingerprint, expires_at = excluded.expires_at,
      absolute_expires_at = excluded.absolute_expires_at, idle_ttl_ms = excluded.idle_ttl_ms`);
  const deleteStatement = database.prepare("DELETE FROM auth_sessions WHERE id_hash = ?");
  const deleteAllStatement = database.prepare("DELETE FROM auth_sessions");
  const deleteExpiredStatement = database.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?");
  const countStatement = database.prepare("SELECT COUNT(*) AS count FROM auth_sessions");
  return {
    get: (idHash) => {
      const row = getStatement.get(idHash) as { expiresAt: number; tokenFingerprint: string; absoluteExpiresAt: number | null; idleTtlMs: number | null } | undefined;
      if (!row) return null;
      const session = { expiresAt: row.expiresAt, tokenFingerprint: row.tokenFingerprint, absoluteExpiresAt: row.absoluteExpiresAt ?? row.expiresAt };
      return row.idleTtlMs == null ? session : { ...session, idleTtlMs: row.idleTtlMs };
    },
    set: (idHash, session) => { setStatement.run(idHash, session.tokenFingerprint, session.expiresAt, session.absoluteExpiresAt ?? session.expiresAt, session.idleTtlMs ?? null); },
    deleteAll: () => { deleteAllStatement.run(); },
    delete: (idHash) => { deleteStatement.run(idHash); },
    deleteExpired: (now) => { deleteExpiredStatement.run(now); },
    count: () => (countStatement.get() as { count: number }).count,
  };
}
