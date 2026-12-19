import type { Dictation } from "@voice/db/schema";

import type { MacView } from "../shared/index";
import { heldFrom } from "./quiet-dictation";

export function macView(
  { heardAt, state }: { heardAt: Date; state: Dictation },
  until: Date = heardAt
): MacView {
  const held = heldFrom(state, until.getTime());
  return {
    asleep: state.asleep && held === null,
    heardAt: heardAt.toISOString(),
    watchedThrough: new Date(
      held !== null && held < until.getTime() ? held : until.getTime()
    ).toISOString(),
  };
}
