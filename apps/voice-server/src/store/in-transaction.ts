import type { Db } from "@voice/db";

export const inTransaction = <T>(
  db: Db,
  decide: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => T
) => db.transaction(decide);
