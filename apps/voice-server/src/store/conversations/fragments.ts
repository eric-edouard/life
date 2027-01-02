import type { Db } from "@voice/db";
import { sql } from "drizzle-orm";

export function fragmentFailures(db: Db, fragment: string) {
  return db.all<{ n: number }>(sql`
    select count(*) as n from events
    where name = 'block.failed' and fields ->> '$.fragment' = ${fragment}`);
}
