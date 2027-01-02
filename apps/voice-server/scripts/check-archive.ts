// The archive's consistency check (src/backup/archive-health.ts): every count should be 0. Read-only.
//   DATABASE_PATH="$HOME/Library/Application Support/Life/voice/archive.sqlite" bun run check:archive
// Exits 1 when an invariant is broken.

import { connect } from "@voice/db";

import { archiveHealth } from "../src/backup/archive-health";

const url = process.env.DATABASE_PATH;
if (url === undefined || url === "") {
  throw new Error("DATABASE_PATH is not set");
}
// Read-only: the file is the live archive.
const db = connect(url, { readonly: true });
const health = archiveHealth(db);
db.$client.close();
process.stdout.write(`${JSON.stringify(health, null, 2)}\n`);
process.exit(Object.values(health).some((n) => n > 0) ? 1 : 0);
