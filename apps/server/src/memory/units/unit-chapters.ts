import type { Unit } from "../../records/unit";
import type { Store } from "../../sources/voice-server/voice-store";
import { liveConversations } from "../../sources/voice-server/voice-turns";
import type { Built } from "./units";
import { isFrozen, MARKED } from "./units";

/** A stored chapter unit as the steps take it: its text the chapter's title and summary (and `MARKED`), its hash as stored. */
const frozenBuilt = (unit: Unit): Built => ({
  messages: [],
  text: [unit.title, unit.summary ?? "", ...(unit.marked ? [MARKED] : [])].join(
    "\n"
  ),
  unit,
});

/**
 * The stored chapter units among `units` whose conversation is live in the store: the one frozen set of both writers
 * (`gather`, `syncVoiceUnits`). A chapter of a conversation the voice server retired or dropped is not, so it goes.
 */
const frozenUnits = (store: Store, units: Unit[]) => {
  const live = liveConversations(store);
  return units.filter((u) => isFrozen(u) && live.has(u.key));
};

export { frozenBuilt, frozenUnits };
