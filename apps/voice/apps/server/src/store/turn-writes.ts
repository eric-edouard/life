import type { Db } from "@voice/db";

export const writeRebuiltTurns = <T>(db: Db, decide: (tx: Db) => T) =>
  db.transaction(decide);
