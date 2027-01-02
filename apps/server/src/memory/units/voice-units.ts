import { voiceKey } from "../../voice-server/voice-server-speakers";
import type {
  VoiceConversation,
  VoiceTurn,
} from "../../voice-server/voice-turns";
import {
  authorOf,
  parseTurnRef,
  turnRef,
} from "../../voice-server/voice-turns";
import type { Deletions } from "../corrections/deletions";
import { cutsOn, isGone, NO_DELETIONS } from "../corrections/deletions";
import type { Truth } from "../identity/read-truth";
import { OWNER } from "../identity/read-truth";
import { localDate, readZones, windowRanges } from "../time/zone-store";
import { voiceUnitId } from "./unit-ids";
import type { Built } from "./units";
import { contentHash, conversationLabel, UNKNOWN } from "./units";

/**
 * What a deletion did to a turn, folded into its unit's hash so the unit is read again: its ref when the turn is gone whole,
 * or each cut's digest (never its words) for one he cut words out of.
 */
const deletionKeysOf = (t: VoiceTurn, deletions: Deletions) => {
  const ref = turnRef(t.jobId, t.turnIndex, t.at);
  return isGone(ref, deletions)
    ? [`${ref} deleted`]
    : cutsOn(ref, deletions).map((c) => `${ref} cut:${c.digest}`);
};

/** A turn's identity: its ref and who the voice server says spoke it (his, its person id, else its name). */
export const turnKey = (t: VoiceTurn) =>
  `${turnRef(t.jobId, t.turnIndex, t.at)} ${t.owner ? OWNER : (authorOf(t) ?? "")}`;

/**
 * An unnamed turn's key for the voice naming read: its ref and its voice's label in its recording, so a guess is of that
 * voice and goes the moment a name is given to it, the voice server matches it or it is relabelled (`memory/people/voice-naming.ts`).
 */
export const unnamedTurnKey = (ref: string, label: string) =>
  `${ref} voice:${label}`;

/** The turn ref a key starts with: of a `turnKey`, an `unnamedTurnKey` or a line of `messages`. */
export const turnRefOf = (key: string) => key.split(" ")[0] ?? "";

/** The voice (its recording and label, `voiceKey`) of an `unnamedTurnKey`. */
export function voiceOfKey(key: string) {
  const [ref = "", label = ""] = key.split(" voice:");
  return voiceKey(parseTurnRef(ref)?.jobId ?? ref, label);
}

/**
 * `V1`, `V2`… for the distinct voices among `keys`, by first appearance: the one numbering of the voices of a part. A
 * key is `unnamedTurnKey`'s.
 */
export function voiceTokensOf(keys: string[]) {
  const tokens = new Map<string, string>();
  for (const key of keys) {
    const voice = voiceOfKey(key);
    if (!tokens.has(voice)) {
      tokens.set(voice, `V${tokens.size + 1}`);
    }
  }
  return tokens;
}

/** A conversation's turns by local day: one voice unit's turns each (`voiceUnitId(c.id, day)`). */
export const turnsByDayOf = (c: VoiceConversation) =>
  Map.groupBy(c.turns, (t) => localDate(t.at));

/**
 * Conversation-days: the turns of one conversation on one local day, cut by code alone (no model), for every
 * conversation that is not the `key` of a chapter unit in `frozenKeys`. Its people are the names the voice server gave them,
 * unresolved (`unknown:`, read by `refOf`), and him when he spoke. Life holds no words: its text is filled when it is
 * read (`voiceText`, words.ts), and its hash is its turns, who the voice server says spoke each (his, its person id, else its
 * name), its marks and what he deleted of it (`deletionKeysOf`), so a turn added, moved, marked or given to someone else
 * (29 Oct 2026: he named 96 voices, and their days kept the old names) or whose words he deleted has it read again.
 * ponytail: words transcribed again under the same turn refs keep the hash; hash the words if re-transcription matters.
 */
export function voiceUnitsOf(
  conversations: VoiceConversation[],
  frozenKeys: Set<string>,
  deletions: Deletions = NO_DELETIONS
): Built[] {
  return conversations
    .filter((c) => !frozenKeys.has(c.id))
    .flatMap((c) =>
      [...turnsByDayOf(c)].flatMap(([date, turns]): Built[] => {
        const [first] = turns;
        if (!first) {
          return [];
        }
        const endOfDay = windowRanges({ from: date, to: date }, readZones()).at(
          -1
        )?.to;
        const marked = turns.flatMap((t) => t.marks);
        const refs = turns.map((t) => turnRef(t.jobId, t.turnIndex, t.at));
        return [
          {
            messages: [],
            text: "",
            unit: {
              date,
              end:
                typeof endOfDay === "string" &&
                endOfDay !== "" &&
                c.endedAt > endOfDay
                  ? endOfDay
                  : c.endedAt,
              hash: contentHash(
                [
                  ...turns.map(turnKey),
                  ...turns.flatMap((t) => deletionKeysOf(t, deletions)),
                  ...marked,
                ].join("\n")
              ),
              id: voiceUnitId(c.id, date),
              key: c.id,
              ...(marked.length > 0 ? { marked } : {}),
              people: [
                ...new Set(
                  turns.flatMap((t) => {
                    if (t.owner) {
                      return [OWNER];
                    }
                    return typeof t.name === "string" && t.name !== ""
                      ? [`${UNKNOWN}${t.name}`]
                      : [];
                  })
                ),
              ].sort(),
              refs: [...new Set([refs[0], refs.at(-1)])].filter(
                (r): r is string => typeof r === "string" && r !== ""
              ),
              schemaVersion: 1,
              source: "voice",
              start: first.at,
              stats: {
                chars: 0,
                fromMe: turns.filter((t) => t.owner).length,
                items: turns.length,
              },
              title: conversationLabel(
                first.at,
                turns.flatMap((t) =>
                  t.owner || typeof t.name !== "string" || t.name === ""
                    ? []
                    : [t.name]
                )
              ),
            },
          },
        ];
      })
    );
}

/** The voice server's person id -> the name in the directory, for the people `truth/people.yaml` holds a `voice` handle for. */
export const voiceNames = (truth: Pick<Truth, "people">) =>
  new Map(
    truth.people.flatMap((p) => {
      const id = p.handles.voice;
      return typeof id === "string" && id !== "" ? [[id, p.name]] : [];
    })
  );
