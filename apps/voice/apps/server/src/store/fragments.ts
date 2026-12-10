import type { Db } from "@voice/db";
import { sql } from "drizzle-orm";

export function fragmentFailures(db: Db, fragment: string) {
  return db.all<{ n: number }>(sql`
    select count(*) as n from events
    where name = 'block.failed' and fields ->> '$.fragment' = ${fragment}`);
}

export const commitFragment = <T>(
  db: Db,
  decide: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => T
) => db.transaction(decide);
