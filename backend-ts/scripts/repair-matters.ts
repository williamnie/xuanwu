import { existsSync } from "node:fs";
import { openDatabase } from "../src/db/database.ts";
import { repairExistingMatters } from "../src/pi/matters/matterLinking.ts";

const [dbPath] = process.argv.slice(2);
if (!dbPath || !existsSync(dbPath)) throw new Error("Usage: bun scripts/repair-matters.ts <existing database path>");
const db = await openDatabase({ dbPath });
try {
  console.log(JSON.stringify(repairExistingMatters(db)));
} finally {
  db.close();
}
