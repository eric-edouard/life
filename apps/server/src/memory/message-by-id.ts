import { SECOND } from "../core/clock";
import type { SourceEvent } from "../records/source";
import type { Descriptor } from "../sources/contract";
import { deletedReadOf } from "./sources";
import { isLifeOutput } from "./units";

// One message opened by its id from its source's store, as `fetch` opens it (`find-refs.ts`) and a forward copies it
// (`resolveDraft`, `draft-send.ts`): what he deleted applied, never Life's own.

/** A message by its id, from its source's store whatever its age (`messageAt`), as its reader gives it; never Life's own. */
export function findMessageIn(
  d: Pick<Descriptor, "kind" | "label" | "messageAt"> &
    Partial<{
      name: string;
      read: (since: Date, before?: Date) => SourceEvent[];
    }>,
  id: string
):
  | { event: SourceEvent; found: true; kind: "message" }
  | { found: false; why: string } {
  if (!(d.messageAt && d.read)) {
    return {
      found: false,
      why: `Life can't open a ${d.label} message by its id: link its unit (unit_…) instead`,
    };
  }
  try {
    const at = d.messageAt(id);
    // A second past its last version: a store may keep instants without milliseconds, compared as text.
    const event =
      at &&
      deletedReadOf(d.name ?? "", d.read)(
        new Date(at.first),
        new Date(Date.parse(at.last) + SECOND)
      ).find((e) => e.id === id && !isLifeOutput(e));
    return event
      ? { event, found: true, kind: "message" }
      : { found: false, why: `no ${d.label} message ${id}` };
  } catch (error) {
    return {
      found: false,
      why: `${d.label} can't be read now: ${(error as Error).message}`,
    };
  }
}
