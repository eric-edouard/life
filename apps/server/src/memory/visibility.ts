import type { Deletions } from "./deletions";
import { deletionsNow } from "./memory-files";

/**
 * Who a read is handed to: his own app (`owner`, proved at pairing), an agent (by the id its token or door proved), or
 * another app (by its OAuth client). Not who wrote it, not a person of his memory.
 */
export type Reader =
  | { kind: "owner" }
  | { id: string; kind: "agent" }
  | { clientId: string; kind: "app" };

/**
 * What `reader` must not be handed, as the deletions snapshot every read already takes: today his deletions alone, the
 * same for every reader (docs/plans: sensitive topics widen it for a reader without his yes).
 */
export const hiddenFor = (_reader: Reader): Deletions => deletionsNow();
