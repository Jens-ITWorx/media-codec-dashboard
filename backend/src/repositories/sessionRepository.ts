import type { DatabaseConnection } from "../db/connection";
import type { SessionStore } from "../security";

export function createSqliteSessionStore(database: DatabaseConnection): SessionStore {
  const getStatement = database.prepare(`SELECT expires_at AS expiresAt, token_fingerprint AS tokenFingerprint, absolute_expires_at AS absoluteExpiresAt
    FROM auth_sessions WHERE id_hash = ?`);
  const setStatement = database.prepare(`INSERT INTO auth_sessions (id_hash, token_fingerprint, expires_at, absolute_expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(id_hash) DO UPDATE SET token_fingerprint = excluded.token_fingerprint, expires_at = excluded.expires_at,
      absolute_expires_at = excluded.absolute_expires_at`);
  const deleteStatement = database.prepare("DELETE FROM auth_sessions WHERE id_hash = ?");
  const deleteExpiredStatement = database.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?");
  const countStatement = database.prepare("SELECT COUNT(*) AS count FROM auth_sessions");
  return {
    get: (idHash) => {
      const row = getStatement.get(idHash) as { expiresAt: number; tokenFingerprint: string; absoluteExpiresAt: number | null } | undefined;
      return row ? { expiresAt: row.expiresAt, tokenFingerprint: row.tokenFingerprint, absoluteExpiresAt: row.absoluteExpiresAt ?? row.expiresAt } : null;
    },
    set: (idHash, session) => { setStatement.run(idHash, session.tokenFingerprint, session.expiresAt, session.absoluteExpiresAt ?? session.expiresAt); },
    delete: (idHash) => { deleteStatement.run(idHash); },
    deleteExpired: (now) => { deleteExpiredStatement.run(now); },
    count: () => (countStatement.get() as { count: number }).count,
  };
}
