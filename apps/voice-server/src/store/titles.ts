import type { Db } from "@voice/db";
import { conversations } from "@voice/db/schema";
import { and, eq, isNull, lte, or } from "drizzle-orm";

export function updateTitle(
  tx: Db,
  id: string,
  title: string | null,
  at: Date
) {
  return tx
    .update(conversations)
    .set({ ownerTitle: title, ownerTitleAt: at })
    .where(
      and(
        eq(conversations.id, id),
        or(
          isNull(conversations.ownerTitleAt),
          lte(conversations.ownerTitleAt, at)
        )
      )
    )
    .returning()
    .get();
}
