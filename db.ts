import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const DB_PATH = process.env.DB_PATH ?? path.resolve(process.cwd(), "clinic.db");
const SCHEMA_PATH = path.resolve(process.cwd(), "appointment-schema.sql");

export const db = new Database(DB_PATH);

export function initDb(): void {
  const schemaSql = fs.readFileSync(SCHEMA_PATH, "utf8");
  db.exec(schemaSql);

  const columns = db.prepare("PRAGMA table_info(appointments)").all() as Array<{ name: string }>;
  const hasPhone = columns.some((column) => column.name === "phone_number");
  if (!hasPhone) {
    db.exec("ALTER TABLE appointments ADD COLUMN phone_number TEXT");
  }
}
