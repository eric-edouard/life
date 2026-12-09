import { parseArgs } from "node:util";
import { addOnOf } from "../core/add-ons";
import { clock, isMeasuredCopy } from "../core/clock";
import { appointments } from "../memory/appointments";
import { changeFeed, readObservation } from "../memory/changes";
import { closeness, readWithPeople } from "../memory/closeness";
import { communicationStyles } from "../memory/communication-styles";
import { writeContactPeople } from "../memory/contact-people";
import {
  conversationSummaries,
  NIGHT_CALLS,
  readConversationSummaryWork,
} from "../memory/conversation-summaries";
import { isTypedCard } from "../memory/decisions/agent-question-lines";
import { readAll } from "../memory/decisions/agent-question-state";
import { answerDecision } from "../memory/decisions/answer-decision";
import { TYPED_ANSWER_REFUSAL } from "../memory/decisions/decision-request";
import { decisionsText } from "../memory/decisions/decisions-text";
import { episodesStep } from "../memory/episodes";
import { writeExchangeCounts } from "../memory/exchange-counts";
import { exchangeReads, readExchangeReadWork } from "../memory/exchange-reads";
import { extract } from "../memory/extract";
import { readsOnce } from "../memory/find-refs";
import { DAYS, gather, hearChatVoiceNotes } from "../memory/gather";
import { collectHistorical } from "../memory/historical-collection";
import { reindex } from "../memory/index-writer";
import { OwnerInstruction } from "../memory/instructions";
import { matterSituations } from "../memory/matters/matter-situations";
import { lookAt, writeWaitChecks } from "../memory/matters/matter-sweep";
import { locked } from "../memory/memory-lock";
import { readMentions } from "../memory/mentions";
import { openById } from "../memory/open-by-id";
import { pages } from "../memory/pages";
import { rebuildPassages } from "../memory/passage-rebuild";
import { placesOf } from "../memory/places";
import { projectSituations } from "../memory/project-situations";
import { area, topicsOf } from "../memory/read-area-page";
import { day } from "../memory/read-day";
import { writeRecordedDays } from "../memory/recorded-days";
import { applyRuleToOpenMatters } from "../memory/rule-matches";
import { runs } from "../memory/run-log";
import { search } from "../memory/search";
import { situations } from "../memory/situations";
import { readSourceUse, sourceUseText } from "../memory/source-use";
import { tiesNow } from "../memory/ties";
import {
  readVoiceNamingWork,
  VOICE_NAMING_CALLS,
  voiceNaming,
} from "../memory/voice-naming";
import { placementOf, readPeople } from "../memory/who";
import { chatsOf } from "../memory/words";
import { dayNow, isDay, lastDays } from "../memory/zones";
import { histories, readHistoryWork, storyTextOf } from "../personal/histories";
import { personaReadingsOf, personas } from "../personal/personas";
import { readPublishedMeeting } from "./appointments-calendar";
import { recordHisCorrection } from "./correct-matter";
import { deleteFromMemoryAndTodoItems } from "./deletion-door";
import { openDecisionOf, openDecisionsNow } from "./inbox";
import { readPeopleAndOrganizations } from "./matter-rows";
import { nightly } from "./nightly";
import { changeSetting } from "./settings-gate";
import { lifeStatus } from "./status/life";

// The memory command line: parses the arguments and calls the steps.

const OPTIONS = {
  about: { type: "string" },
  again: { type: "boolean" },
  all: { type: "boolean" },
  at: { type: "string" },
  before: { type: "string" },
  chat: { type: "string" },
  cursor: { type: "string" },
  days: { type: "string" },
  defer: { type: "string" },
  dry: { type: "boolean" },
  force: { type: "boolean" },
  from: { type: "string" },
  "from-turn": { type: "string" },
  json: { type: "boolean" },
  latitude: { type: "string" },
  limit: { type: "string" },
  longitude: { type: "string" },
  moves: { type: "boolean" },
  only: { type: "string" },
  parallel: { type: "string" },
  part: { type: "string" },
  person: { type: "string" },
  place: { type: "string" },
  radius: { type: "string" },
  rebuild: { type: "boolean" },
  run: { type: "string" },
  since: { type: "string" },
  span: { type: "string" },
  steps: { type: "string" },
  to: { type: "string" },
  types: { type: "string" },
  until: { type: "string" },
  who: { type: "string" },
} as const;

const parse = (args: string[]) =>
  parseArgs({ allowPositionals: true, args, options: OPTIONS });
type Values = ReturnType<typeof parse>["values"];

/**
 * A step command: prints the step's summary; a non-zero exit when anything failed. It holds the nightly's lock, so the
 * watcher doesn't sync while a hand-run step writes memory/.
 */
export const step =
  (run: (values: Values) => Promise<{ failed: number }>): Handler =>
  async (values) => {
    const summary = await locked(() => run(values));
    if (!summary) {
      return 1;
    }
    console.log(JSON.stringify(summary));
    return summary.failed > 0 ? 1 : 0;
  };

type Handler = (values: Values, rest: string[]) => Promise<number>;

/**
 * A hand-run step's evidence: `--from` to `--to` (one day when `--to` is left out), else its last `--days` days,
 * gathered once for it (a processing run gathers once for all its steps).
 */
const gathered = async (v: Values) => {
  const to = v.to ?? v.from;
  if ((v.from || v.to) && !(v.from && isDay(v.from) && to && isDay(to))) {
    throw new Error("--from is a day (YYYY-MM-DD), and --to one only with it");
  }
  return gather(
    v.from && to
      ? { from: v.from, to }
      : lastDays(clock(), Number(v.days ?? DAYS)),
    await readPeople()
  );
};

/** Prints a read command's answer; no answer (arguments missing) is a usage error. */
async function printed(
  answer: Promise<string | Record<string, unknown> | null> | string | null
) {
  const read = await answer;
  const text =
    read !== null && typeof read === "object"
      ? JSON.stringify(read, null, 1)
      : read;
  if (!text) {
    return usage();
  }
  console.log(text);
  return 0;
}

/** Prints a status read as JSON. */
async function json(answer: Promise<unknown>) {
  try {
    console.log(JSON.stringify(await answer, null, 1));
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
}

const list = (v?: string) => v?.split(",").filter(Boolean);
const words = (rest: string[]) => rest.join(" ").trim();
const count = (n?: string) => (n === undefined ? undefined : Number(n));
/** The longest window `source-use` reads: a day of the log a day back. */
const MAX_SOURCE_USE_DAYS = 90;

const HANDLERS: Record<string, Handler> = {
  /** `answer-decision <ref> <option> [note] [--person person:<id>]`: his answer to an open check (`answerDecision`), through its kind's writer; never his typed card (his phone's alone), and never a Send (`via` session sends nothing). */
  "answer-decision": (values, [ref = "", option = "", ...note]) =>
    ref && option
      ? json(
          Promise.try(() => {
            const stored = readAll().get(ref);
            if (stored && isTypedCard(stored)) {
              throw new Error(TYPED_ANSWER_REFUSAL);
            }
            return openDecisionOf(ref);
          })
            .then((check) =>
              answerDecision(
                check,
                {
                  note: words(note) || undefined,
                  options: [option],
                  person: values.person,
                },
                "session",
                {
                  changeSetting: (changes, allowedBy) =>
                    changeSetting(changes, allowedBy, "card", { by: "card" }),
                }
              )
            )
            .then(({ done, ref: answered }) => ({ done, ref: answered }))
        )
      : usage(),
  appointments: step(() => appointments()),
  area: (_values, rest) => printed(rest.length > 0 ? area(words(rest)) : null),
  changes: (v) =>
    json(
      changeFeed({
        ...v,
        limit: count(v.limit),
        types: list(v.types),
      })
    ),
  chats: (values) => printed(chatsOf(values)),
  closeness: step(async () => closeness(await readWithPeople())),
  "communication-styles": step(async () =>
    communicationStyles(await readWithPeople(new Date(0)))
  ),
  /** `contact-people`: names the senders his Contacts know (the night does; this is its first build and a replay). */
  "contact-people": step(() => writeContactPeople()),
  /**
   * `conversation-summaries [--from day] [--force]`: what the conversation summaries would write (conversations and
   * parts with none, in the night's window, or from `--from`), with no model; `--force` writes them, as the night does:
   * the night's share, or with `--from` all of them.
   */
  "conversation-summaries": step(async (v) => {
    const found = await readConversationSummaryWork(
      clock(),
      await readPeople(),
      { from: v.from }
    );
    return v.force
      ? conversationSummaries(
          found,
          v.from ? Number.POSITIVE_INFINITY : NIGHT_CALLS
        )
      : { ...found.counts, failed: 0 };
  }),
  /** `correct '<json>'`: appends what the owner said to memory/corrections.jsonl (checked, stamped). */
  async correct(_values, rest) {
    try {
      const said = await recordHisCorrection(JSON.parse(rest.join(" ")));
      console.log(`recorded ${said.kind} in memory/corrections.jsonl`);
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return usage();
    }
  },
  day: (_values, [date = ""]) => printed(isDay(date) ? day(date) : null),
  /** `decisions`: everything waiting on his word (`openDecisionsNow`), counted by kind and by what rides on it, then every row. Read-only. */
  async decisions() {
    console.log(decisionsText(await openDecisionsNow()));
    return 0;
  },
  /**
   * `delete '<json>' [--dry]`: what a deletion of those refs, cuts or `about` would lose, and with `--dry` nothing more;
   * else, with the preview's `confirm` in the JSON, the deletion itself (`deleteFromMemory`).
   */
  async delete(values, rest) {
    try {
      const said = JSON.parse(rest.join(" "));
      console.log(
        JSON.stringify(
          await deleteFromMemoryAndTodoItems(
            values.dry ? { ...said, confirm: undefined } : said
          ),
          null,
          1
        )
      );
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return usage();
    }
  },
  episodes: step(async (v) => episodesStep(await gathered(v))),
  /** `exchange-counts`: counts every exchange of every year again (the night does; this is its first build and a replay). */
  "exchange-counts": step(async () =>
    writeExchangeCounts(
      await readWithPeople(new Date(0)),
      (await readPeople()).resolve
    )
  ),
  /**
   * `exchange-reads [--days n] [--force]`: what the mentions read would ask of the exchanges finished in the
   * last `n` days (the night's window by default), counted with no model; `--force` asks them, as the night does.
   */
  "exchange-reads": step(async (v) => {
    const now = clock();
    const pending = readExchangeReadWork(
      await readWithPeople(new Date(0)),
      await readPeople(),
      now,
      lastDays(now, Number(v.days ?? DAYS)).from
    );
    if (!pending) {
      return { failed: 1 };
    }
    return v.force
      ? exchangeReads(pending)
      : {
          calls: pending.length,
          exchanges: pending.reduce((n, p) => n + p.call.starts.length, 0),
          failed: 0,
        };
  }),
  extract: step(async (v) => extract(await gathered(v))),
  fetch: (values, [id]) =>
    printed(
      id
        ? openById(
            id,
            count(values["from-turn"]),
            count(values.limit),
            readPeopleAndOrganizations,
            readsOnce(readPublishedMeeting),
            { at: values.at, until: values.until }
          )
        : null
    ),
  /**
   * `hear-voice-notes --from d --to d`: the chat voice notes of those days heard (the voice server, no model). No lock: a line
   * of memory/files.jsonl is a synchronous append. `historical-units` for those months then shows the words in older units.
   */
  "hear-voice-notes": async (v) => {
    const to = v.to ?? v.from;
    if (!(v.from && isDay(v.from) && to && isDay(to))) {
      throw new Error("--from is a day (YYYY-MM-DD), --to too or left out");
    }
    console.log(JSON.stringify(await hearChatVoiceNotes({ from: v.from, to })));
    return 0;
  },
  "historical-units": step((v) => collectHistorical(v)),
  /**
   * `histories [--from YYYY-MM] [--force]`: what the histories would read (people, months, calls and a token ceiling),
   * with no model; `--force` reads it, as the night does once the `histories` add-on is on.
   */
  histories: step(async (v) => {
    const from = v.from ?? addOnOf("histories")?.from;
    if (!from) {
      throw new Error(
        "histories needs --from YYYY-MM, or the `histories` add-on"
      );
    }
    const pending = await readHistoryWork(
      await readWithPeople(new Date(0)),
      await readPeople(),
      { from, today: dayNow() }
    );
    if (!pending) {
      return { failed: 1 };
    }
    return v.force ? histories(pending) : { ...pending.counts, failed: 0 };
  }),
  async index() {
    await reindex();
    return 0;
  },
  /** `look-at <matter ids…> | --moves [--limit n] [--parallel n]`: the observer looks now (`lookAt`), as the night would. */
  "look-at": (values, rest) =>
    rest.length > 0 || values.moves
      ? json(
          lookAt(rest, {
            limit: count(values.limit),
            moves: Boolean(values.moves),
            parallel: count(values.parallel),
          })
        )
      : usage(),
  "matter-situations": step(async () => matterSituations(await readPeople())),
  /** `mentions`: the kept mentions (the night's) counted by how they are placed, as of today. Counts only, never a word. */
  mentions: async () => {
    const kept = readMentions();
    if (!kept) {
      console.error("no mentions kept yet: the night keeps them");
      return 1;
    }
    const people = await readPeople();
    const ties = tiesNow(people);
    const all = Object.values(kept).flat();
    const byProof: Record<string, number> = {};
    for (const m of all) {
      const proof = placementOf(m, people, ties)?.proof ?? "unknown";
      byProof[proof] = (byProof[proof] ?? 0) + 1;
    }
    console.log(
      JSON.stringify({
        byProof,
        days: Object.keys(kept).length,
        mentions: all.length,
      })
    );
    return 0;
  },
  nightly: (values) => nightly(Number(values.days ?? DAYS), values.force),
  observation: (_values, [id = ""]) => json(readObservation(id)),
  pages: step((v) => pages({ only: v.only, rebuild: v.rebuild })),
  passages: step((v) => rebuildPassages(v)),
  person: (values, rest) =>
    printed(readPeopleAndOrganizations(words(rest) || undefined, values)),
  personas: step(async () => personas(await readWithPeople(new Date(0)))),
  places: (v) =>
    printed(
      placesOf({
        ...v,
        latitude: count(v.latitude),
        longitude: count(v.longitude),
        radiusM: count(v.radius),
      })
    ),
  "project-situations": step(async () => projectSituations(await readPeople())),
  /** `recorded-days`: asks the voice server again which days the pendant recorded (the night does; this is its first build and a replay). */
  "recorded-days": step(writeRecordedDays),
  /** `rule-matches <instruction line>`: his recorded rule applied to the open matters as the door applies it (`applyRuleToOpenMatters`); a measured copy's only (the replay, `scripts/replay.ts --rules`). */
  "rule-matches": (_values, rest) =>
    isMeasuredCopy()
      ? json(
          applyRuleToOpenMatters(
            OwnerInstruction.parse(JSON.parse(words(rest)))
          )
        )
      : usage(),
  runs: (v) =>
    json(
      runs({ cursor: v.cursor, limit: count(v.limit), steps: list(v.steps) })
    ),
  search: (values, rest) =>
    printed(rest.length > 0 ? search(words(rest), values) : null),
  situations: step(() =>
    situations({ personaOf: personaReadingsOf, storyOf: storyTextOf })
  ),
  /** `source-use [--days 7] [--json]`: what each source costs a day (items, units, readers, reads per unit, tokens, dollars). */
  "source-use": (v) => {
    const days = count(v.days) ?? 7;
    if (!(Number.isInteger(days) && days >= 1 && days <= MAX_SOURCE_USE_DAYS)) {
      return usage();
    }
    return v.json
      ? json(readSourceUse(days))
      : printed(readSourceUse(days).then((u) => sourceUseText(u, days)));
  },
  status: () => json(lifeStatus()),
  /** `sweep-matters <out> --only <ids> [--defer <ids>]`: a measured copy's matters looked at now, their waits written to `out` (`writeWaitChecks`). */
  "sweep-matters": (values, [out = ""]) =>
    out && values.only
      ? json(writeWaitChecks(out, list(values.only) ?? [], list(values.defer)))
      : usage(),
  topics: (values, rest) =>
    printed(topicsOf(words(rest) || undefined, values.person)),
  /**
   * `voice-naming [--from day] [--force] [--again]`: how many parts of the conversations the summaries examine have voices to name
   * and how many calls are due, with no model; `--force` makes them as the night does once his `voiceNaming` setting is
   * on: the night's share, or with `--from` all of them; `--again` asks parts again even when a reply is stored. Needs a voice server with `GET /speakers/voices`.
   */
  "voice-naming": step(async (v) => {
    const work = await readVoiceNamingWork(
      await readConversationSummaryWork(clock(), await readPeople(), {
        from: v.from,
      }),
      await readPeople(),
      undefined,
      undefined,
      { again: v.again }
    );
    return v.force
      ? voiceNaming(
          work,
          v.from ? Number.POSITIVE_INFINITY : VOICE_NAMING_CALLS
        )
      : { ...work.counts, failed: 0 };
  }),
};

function usage() {
  console.error(
    "usage: bun life memory episodes [--days 7 | --from d [--to d]] | extract [--days 7 | --from d [--to d]] | appointments | historical-units [--from d --to d] | hear-voice-notes --from d [--to d] | passages [--from d --to d] | closeness | communication-styles | contact-people | exchange-counts | exchange-reads [--days 7] [--force] | conversation-summaries [--from d] [--force] | voice-naming [--from d] [--force] [--again] | mentions | recorded-days | histories [--from YYYY-MM] [--force] | personas | pages [--only <id>] [--rebuild] | nightly [--force] | index | correct '<json>' | delete '<json>' [--dry] | answer-decision <ref> <option> [why] [--person person:<id>] | search <words> [--from d] [--to d] | fetch <id> [--from-turn n] [--limit n] [--at instant] [--until instant] | day <YYYY-MM-DD> | person [name] [--before d] [--part now|latest|reach|page|persona|story|year|month|evidence] [--span YYYY[-MM] | <accounts to skip, for reach>] | places --at <instant|date> | --place <name> | --latitude n --longitude n [--radius m] [--from d] [--to d] | area <id> | chats --who <name|handle> | --chat <id> [--from d] [--to d] [--before instant] | topics [tag] [--person <id>] | decisions | status | runs [--steps a,b] [--cursor c] [--limit n] | source-use [--days 7] [--json] | changes [--types a,b] [--about ref] [--run r] [--since iso] [--cursor c] [--limit n] | observation <obs_id> | look-at <matter ids…> | --moves [--limit n] [--parallel n]"
  );
  return Promise.resolve(2);
}

export function memoryCommand(args: string[]): Promise<number> {
  const { positionals, values } = parse(args);
  const [name = "", ...rest] = positionals;
  const handler = HANDLERS[name];
  return handler ? handler(values, rest) : usage();
}
