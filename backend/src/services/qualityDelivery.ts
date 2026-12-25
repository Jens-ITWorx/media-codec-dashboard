import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { DatabaseConnection } from "../db/connection";
import type { OllamaClient } from "../integrations/ollamaClient";

type Row = {
  request_id: string; target: string; fingerprint: string; model: string;
  payload: string | null; job_id: string | null; state: string;
};

export function createQualityDelivery(db: DatabaseConnection, transport: NonNullable<OllamaClient["delivery"]>,
  apply: (row: Row, content: string) => boolean) {
  // Keep the outbox on the persistent database mount, separate from the
  // rollback-compatible library schema. No credentials enter either store.
  if (!(db.pragma("database_list") as {name: string}[]).some(entry => entry.name === "delivery")) {
    db.prepare("ATTACH DATABASE ? AS delivery").run(db.memory ? ":memory:" : db.name + ".delivery");
    db.exec(`
CREATE TABLE IF NOT EXISTS delivery.quality_delivery (
  request_id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  model TEXT NOT NULL,
  payload TEXT,
  job_id TEXT UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('pending','review','receipt','received','failed','stale')),
  updated INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS delivery.quality_delivery_active ON quality_delivery(target) WHERE state IN ('pending','review');
`);
  }
  const running = new Map<string, Promise<void>>();
  const read = (key: string) => db.prepare("SELECT * FROM quality_delivery WHERE request_id=?").get(key) as Row;
  const mark = (key: string, state: string) => db.prepare(
    "UPDATE quality_delivery SET state=?,payload=NULL,updated=unixepoch() WHERE request_id=?"
  ).run(state, key);
  const commit = db.transaction((key: string, content: string) => {
    const current = read(key);
    if (current.state !== "pending" || !current.job_id) return;
    // WAL cannot guarantee a cross-file commit after power loss. The
    // authoritative marker therefore lives beside the report in main.
    const action = "quality-analysis:" + current.job_id;
    const committed = db.prepare("SELECT 1 FROM main.integration_audit WHERE integration='quality-ai' AND action=?").get(action);
    if (!committed) {
      if (!apply(current, content)) { mark(key, "stale"); return; }
      db.prepare("INSERT INTO main.integration_audit (integration,action,item_count,status,created_at) VALUES ('quality-ai',?,1,'submitted',?)")
        .run(action, new Date().toISOString());
    }
  });

  async function step(key: string) {
    const row = read(key);
    if (row.state === "pending") {
      const response = row.job_id
        ? await transport.request("/v1/jobs/" + row.job_id, "GET")
        : await transport.request("/v1/chat/completions", "POST", key, row.payload!);
      if (!db.open) return;
      if (response.status === 409) {
        const job = await response.json();
        if (db.open && !row.job_id && typeof job.id === "string" && /^[a-f0-9]{32}$/.test(job.id)) {
          db.prepare("UPDATE quality_delivery SET job_id=? WHERE request_id=?").run(job.id, key);
        }
        if (db.open) mark(key, "review");
        return;
      }
      if ([404, 422].includes(response.status)) { mark(key, "failed"); return; }
      if (!response.ok) throw new Error("Analyse tijdelijk niet beschikbaar");
      const job = await response.json();
      if (!db.open) return;
      if (typeof job.id !== "string" || !/^[a-f0-9]{32}$/.test(job.id) || (row.job_id && row.job_id !== job.id)) {
        mark(key, "review");
        return;
      }
      if (!row.job_id) db.prepare("UPDATE quality_delivery SET job_id=?,payload=NULL WHERE request_id=?").run(job.id, key);
      if (job.status === "failed") { mark(key, "failed"); return; }
      if (job.status !== "done") return;
      const content = job.result?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.length > 65536) { mark(key, "review"); return; }
      try {
        commit.immediate(key, content);
        if (read(key).state === "pending") mark(key, "receipt");
      }
      catch (error) {
        if (error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError")) mark(key, "review");
        else throw error;
      }
    }
    const current = read(key);
    if (current.state === "receipt") {
      const ack = await transport.request("/v1/inbox/" + current.job_id, "POST");
      if (db.open && (ack.ok || ack.status === 404)) mark(key, "received");
    }
  }

  function tick(key: string) {
    const task = running.get(key) ?? step(key).finally(() => running.delete(key));
    running.set(key, task);
    return task;
  }

  let recovering = false;
  return {
    async recover() {
      if (recovering || !db.open) return;
      recovering = true;
      try {
        const expired = "state IN ('received','failed','stale') AND updated < unixepoch()-604800";
        if (db.prepare("SELECT 1 FROM quality_delivery WHERE " + expired + " LIMIT 1").get()) {
          db.prepare("DELETE FROM quality_delivery WHERE " + expired).run();
        }
        const rows = db.prepare("SELECT request_id FROM quality_delivery WHERE state IN ('pending','receipt') ORDER BY rowid").all() as { request_id: string }[];
        for (const row of rows) {
          if (!db.open) return;
          await tick(row.request_id).catch(() => undefined);
        }
      } finally { recovering = false; }
    },
    async submit(target: string, fingerprint: string, payload: string) {
      const request = db.transaction(() => {
        const existing = db.prepare("SELECT * FROM quality_delivery WHERE target=? AND state IN ('pending','review')").get(target) as Row | undefined;
        if (existing) {
          if (existing.fingerprint !== fingerprint || existing.state === "review") throw new Error("Eerdere analyse wacht op controle");
          return existing.request_id;
        }
        const key = randomUUID();
        db.prepare("INSERT INTO quality_delivery(request_id,target,fingerprint,model,payload,state,updated) VALUES(?,?,?,?,?,'pending',unixepoch())")
          .run(key, target, fingerprint, JSON.parse(payload).model, payload);
        return key;
      });
      const key = request.immediate();
      const until = Date.now() + transport.timeoutMs;
      do {
        await tick(key).catch(() => undefined);
        const row = read(key);
        if (["receipt", "received"].includes(row.state)) return;
        if (row.state !== "pending") throw new Error("Analyse niet toegepast: " + row.state);
        await delay(1000);
      } while (Date.now() < until);
      throw new Error("Analyse is nog in behandeling. Het rapport wordt automatisch bijgewerkt.");
    },
  };
}
