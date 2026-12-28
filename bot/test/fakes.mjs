// Shared offline fakes for the tests: a D1 look-alike on node:sqlite and a helper to build webhook messages.
// batch() mirrors D1: all statements run in ONE transaction, in order, and an error rolls everything back.
import { DatabaseSync } from "node:sqlite";

export function makeDB() {
  const sqlite = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    sql,
    bind: (...a) => stmt(sql, a),
    runSync: () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
  });
  const DB = {
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      sqlite.exec("BEGIN");
      try {
        const out = list.map((s) => s.runSync());
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return { DB, sqlite };
}
