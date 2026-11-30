import type { RunnerDatabase } from "./database.ts";
import type { Database as SQLiteDatabase } from "bun:sqlite";

export function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

export function lastInsertID(db: RunnerDatabase): number {
  return db.sqlite.query<{ id: number }, []>("select last_insert_rowid() as id").get()?.id ?? 0;
}

export function addFilter(
  clauses: string[],
  args: Array<number | string>,
  expression: string,
  value: number | string | undefined
): void {
  if (value === undefined || value === "") return;
  clauses.push(expression);
  args.push(value);
}

export function addTypeFilter(
  clauses: string[],
  args: Array<number | string>,
  column: string,
  operator: "in" | "not in",
  values: string[]
): void {
  clauses.push(`${column} ${operator} (${values.map(() => "?").join(", ")})`);
  args.push(...values);
}

export function columnNames(connection: RunnerDatabase, table: string): string[] {
  return connection.sqlite.query(`pragma table_info(${table})`).all()
    .map((row) => (row as { name: string }).name);
}

export function addColumn(sqlite: SQLiteDatabase, name: string, definition: string): void {
  const exists = sqlite.query<{ count: number }, [string]>(
    "select count(*) as count from pragma_table_info('im_interaction_bindings') where name=?"
  ).get(name)?.count === 1;
  if (!exists) sqlite.run(`alter table im_interaction_bindings add column ${name} ${definition}`);
}

export function tableExists(db: RunnerDatabase, table: string): boolean {
  const row = db.sqlite.query<{ name: string }, [string]>(
    "select name from sqlite_master where type='table' and name=?"
  ).get(table);
  return row?.name === table;
}

export function addIntegerFilter(clauses: string[], args: Array<number | string>, sql: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("event projection cursor must be a positive integer");
  clauses.push(sql);
  args.push(value);
}

export function tableColumns(sqlite: SQLiteDatabase, table: string): Set<string> {
  return new Set(sqlite.query<{ name: string }, []>(`pragma table_info(${table})`).all().map((row) => row.name));
}

export type SQLValue = number | string;
