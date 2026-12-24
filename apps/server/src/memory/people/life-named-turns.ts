import { ownerPersonIdsOf } from "../../voice-server/voice-server-speakers";
import type { Store } from "../../voice-server/voice-store";
import { parseTurnRefAt, turnNamingOf } from "../../voice-server/voice-turns";
import { OWNER } from "../identity/read-truth";
import { READ_REPLIES } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { voiceUnitId } from "../units/unit-ids";
import { turnRefOf } from "../units/voice-units";
import type { People } from "./read-people";
import { voiceGuessesNow } from "./voice-guesses";
import { voicePersonOf } from "./who";

// "Named by Life" (docs/glossary.md): an unnamed recorded turn the voice naming is sure about. The one rule, read by the
// index writer alone; the name is looked up where someone reads (`search/named-by-life.ts`), never written into memory.

/** The prompts whose `sure` passed the gate (plan/2026-12-22-voice-naming-sure.md): a later one is added by hand. */
const PASSED = new Set(["memory-voice-naming.v5"]);

export interface LifeNamedTurn {
  /** The turn's ref (`turnRef`). */
  ref: string;
  at: string;
  unit: string;
  person: string;
  /** False when the owner or the sound has named the turn since: the name is theirs, and not marked. */
  byLife: boolean;
}

export function readLifeNamedTurns(
  store: Store,
  people: Pick<People, "names" | "refOf" | "resolve">,
  where = READ_REPLIES
): LifeNamedTurn[] {
  const read = turnNamingOf(store);
  const owners = new Set(
    [...ownerPersonIdsOf(store)].flatMap((id) => {
      const ref = voicePersonOf(people.resolve, id, null);
      return ref === null ? [] : [ref];
    })
  );
  const isPerson = (ref: string) =>
    ref.startsWith("person:") && !owners.has(ref);
  // Newest guess of each key first, filtered second: a newer "unknown" or `likely` removes an older `sure`.
  return [...voiceGuessesNow(people, where)].flatMap(([key, guess]) => {
    if (
      guess.confidence !== "sure" ||
      !PASSED.has(guess.prompt) ||
      !isPerson(guess.person)
    ) {
      return [];
    }
    const ref = turnRefOf(key);
    const turn = parseTurnRefAt(ref);
    const row = turn && read(turn.jobId, turn.turnIndex, turn.at);
    if (!(turn && row)) {
      return [];
    }
    let person: string | null = null;
    let byLife = false;
    if (row.personId !== null || row.personName !== null || row.owner) {
      person = row.owner
        ? OWNER
        : voicePersonOf(people.resolve, row.personId, row.personName);
    } else if (!row.noOne && key.endsWith(` voice:${row.label ?? "speaker"}`)) {
      person = guess.person;
      byLife = true;
    }
    return person !== null
      ? [
          {
            at: turn.at,
            byLife,
            person,
            ref,
            unit: voiceUnitId(row.conversation, localDate(turn.at)),
          },
        ]
      : [];
  });
}
