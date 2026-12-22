/**
 * Subconjunto de la API de D1 que usa la app. `D1Database` lo cumple estructuralmente
 * (ver worker.ts) y los tests lo implementan sobre node:sqlite (test-d1.ts).
 */
export type Row = Record<string, unknown>;
export type StmtResult<T = Row> = { results: T[]; meta: { changes: number; last_row_id: number } };

export interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T = Row>(): Promise<T | null>;
  all<T = Row>(): Promise<StmtResult<T>>;
  run(): Promise<StmtResult>;
}

export interface Db {
  prepare(sql: string): Stmt;
  /** Atómico: todas las sentencias en una transacción. Cuenta como una sola consulta. */
  batch(statements: Stmt[]): Promise<StmtResult[]>;
}

export const stmt = (db: Db, sql: string, ...params: unknown[]): Stmt => db.prepare(sql).bind(...params);

export const first = <T = Row>(db: Db, sql: string, ...params: unknown[]): Promise<T | null> => stmt(db, sql, ...params).first<T>();

export async function all<T = Row>(db: Db, sql: string, ...params: unknown[]): Promise<T[]> {
  return (await stmt(db, sql, ...params).all<T>()).results;
}

export async function run(db: Db, sql: string, ...params: unknown[]): Promise<{ changes: number; lastId: number }> {
  const { meta } = await stmt(db, sql, ...params).run();
  return { changes: meta.changes, lastId: meta.last_row_id };
}

/** Resultados de un batch sin los de las sentencias previas `pre`. */
export const after = (results: StmtResult[], pre: Stmt[]) => results.slice(pre.length).map((r) => r.results);

/** D1 devuelve los BLOB como number[]; node:sqlite como Uint8Array. */
export const toBytes = (v: unknown): Uint8Array => new Uint8Array(v as ArrayLike<number>);
