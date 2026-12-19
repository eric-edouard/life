// Live short button presses from a wearable (docs/voice/research/hey-life.md): each marks the end
// of a preceding spoken request. The voice server accelerates block closure through `pressedAt`,
// waits for Mac ordered proof and any overlapping transcription job, then stamps `readyAt` and
// emits the press on the change feed for Life's watcher. Instants and ids only.
import { clock } from "@life/server/src/core/clock";
import { sql } from "drizzle-orm";
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { instant } from "./columns";

export const buttonPresses = sqliteTable(
  "button_presses",
  {
    id: text("id").primaryKey(),
    pressedAt: instant("pressed_at").notNull(),
    readyAt: instant("ready_at"),
    receivedAt: instant("received_at").notNull().$defaultFn(clock),
    sourceId: text("source_id").notNull(),
  },
  (t) => [
    index("button_presses_source_pressed").on(t.sourceId, t.pressedAt),
    // Pending presses oldest first across sources (job-claim.ts), so no sort; a source's own seek reads the few.
    index("button_presses_pending")
      .on(t.pressedAt, t.sourceId)
      .where(sql`${t.readyAt} is null`),
  ]
);
