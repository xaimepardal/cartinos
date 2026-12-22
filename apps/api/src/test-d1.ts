// Adaptador de test: el subconjunto de D1 que usa la app (d1.ts) sobre node:sqlite en memoria.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Db, Row, Stmt, StmtResult } from './core/d1.ts';

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'migrations');

function toSql(v: unknown): SQLInputValue {
  if (v === undefined) throw new TypeError('D1_TYPE_ERROR: Type "undefined" not supported');
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return v as SQLInputValue;
}

/** Como D1: los BLOB salen como number[]. */
const fromSql = (row: Record<string, unknown>): Row =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? Array.from(v) : v]));

class SqliteStmt implements Stmt {
  #db: DatabaseSync;
  #sql: string;
  #params: SQLInputValue[];
  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.#db = db;
    this.#sql = sql;
    this.#params = params;
  }

  bind(...values: unknown[]): Stmt {
    return new SqliteStmt(this.#db, this.#sql, values.map(toSql));
  }

  async first<T = Row>(): Promise<T | null> {
    return this.exec().results[0] as T ?? null;
  }

  async all<T = Row>(): Promise<StmtResult<T>> {
    return this.exec() as StmtResult<T>;
  }

  async run(): Promise<StmtResult> {
    return this.exec();
  }

  exec(): StmtResult {
    const results = this.#db.prepare(this.#sql).all(...this.#params).map((r) => fromSql(r as Record<string, unknown>));
    const meta = this.#db.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get() as StmtResult['meta'];
    return { results, meta };
  }
}

export function openTestDb(): Db & { close(): void } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return {
    prepare: (sql) => new SqliteStmt(db, sql),
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => (s as SqliteStmt).exec());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    close: () => db.close(),
  };
}
