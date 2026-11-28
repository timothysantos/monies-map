// A database that reads for real and writes nothing: the assistant intake's
// preview (DOMAIN.md "Assistant Intake", "Preview") runs the very same
// validation, matching, share derivation and commands as a real send against
// it, so its answers are the real send's, and no row anywhere changes.
//
// A statement is a read when it starts with SELECT, PRAGMA or EXPLAIN, or is
// a WITH whose text names no INSERT, UPDATE, DELETE or REPLACE. Every other
// statement (and every db.exec) answers as an empty success without running;
// db.batch runs its reads and answers its writes the same way. Proved by
// tests/assistant-intake-preview.test.mjs, which compares every table before
// and after.

const READ_START = /^\s*(SELECT|PRAGMA|EXPLAIN)\b/i;
const WITH_START = /^\s*WITH\b/i;
const WRITES = /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i;

export function isReadStatement(sql: string) {
  return READ_START.test(sql) || (WITH_START.test(sql) && !WRITES.test(sql));
}

const EMPTY_RESULT = { success: true, results: [], meta: { changes: 0, last_row_id: 0, duration: 0, rows_read: 0, rows_written: 0 } };

function dryStatement(sql: string, statement: D1PreparedStatement): D1PreparedStatement {
  const read = isReadStatement(sql);
  return new Proxy(statement, {
    get(target, property) {
      if (property === "bind") {
        return (...values: unknown[]) => dryStatement(sql, target.bind(...values));
      }
      if (!read && (property === "run" || property === "all")) return async () => ({ ...EMPTY_RESULT, results: [] });
      if (!read && property === "first") return async () => null;
      if (!read && property === "raw") return async () => [];
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

export function dryRunDatabase(db: D1Database): D1Database {
  return new Proxy(db, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => dryStatement(sql, target.prepare(sql));
      }
      if (property === "batch") {
        // Each statement is one of ours: a read runs, a write answers empty.
        return async (statements: D1PreparedStatement[]) => Promise.all(statements.map((statement) => statement.all()));
      }
      if (property === "exec") {
        return async () => ({ count: 0, duration: 0 });
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}
