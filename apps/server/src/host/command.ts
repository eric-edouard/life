import { Command } from "commander";
import { isMeasuredCopy } from "../core/clock";
import { changeFeed, readObservation } from "../memory/changes";
import { isTypedCard } from "../memory/decisions/agent-question-lines";
import { readAll } from "../memory/decisions/agent-question-state";
import { answerDecision } from "../memory/decisions/answer-decision";
import { TYPED_ANSWER_REFUSAL } from "../memory/decisions/decision-request";
import { decisionsText } from "../memory/decisions/decisions-text";
import { readsOnce } from "../memory/find-refs";
import { DAYS } from "../memory/gather";
import { OwnerInstruction } from "../memory/instructions";
import { matterSituations } from "../memory/matters/matter-situations";
import { lookAt, writeWaitChecks } from "../memory/matters/matter-sweep";
import { locked } from "../memory/memory-lock";
import { readMentions } from "../memory/mentions";
import { openById } from "../memory/open-by-id";
import { placesOf } from "../memory/places";
import { area, topicsOf } from "../memory/read-area-page";
import { day } from "../memory/read-day";
import { applyRuleToOpenMatters } from "../memory/rule-matches";
import { runs } from "../memory/run-log";
import { search } from "../memory/search";
import { readSourceUse, sourceUseText } from "../memory/source-use";
import { tiesNow } from "../memory/ties";
import { placementOf, readPeople } from "../memory/who";
import { chatsOf } from "../memory/words";
import { isDay } from "../memory/zones";
import { readPublishedMeeting } from "./appointments-calendar";
import { type ExitSlot, runCommander, setExit } from "./cli-output";
import { recordHisCorrection } from "./correct-matter";
import { deleteFromMemoryAndTodoItems } from "./deletion-door";
import { openDecisionOf, openDecisionsNow } from "./inbox";
import { readPeopleAndOrganizations } from "./matter-rows";
import { nightly } from "./nightly";
import {
  PROCESSING_STEPS,
  type ProcessingStep,
  type ProcessingStepOptions,
  stepContext,
} from "./processing-steps";
import { changeSetting } from "./settings-gate";
import { lifeStatus } from "./status/life";

// The memory command line (`bun life memory …`): Commander subcommands auto-registered from `PROCESSING_STEPS`,
// beside the memory read and correction subcommands.

/**
 * A step command: prints the step's summary; a non-zero exit when anything failed. It holds the nightly's lock, so the
 * watcher doesn't sync while a hand-run step writes memory/.
 */
export async function runLockedStep(run: () => Promise<{ failed: number }>) {
  const summary = await locked(run);
  if (!summary) {
    return 1;
  }
  console.log(JSON.stringify(summary));
  return summary.failed > 0 ? 1 : 0;
}

/** Legacy helper shape used by `cli.ts`'s `import` command. */
export const step =
  <T extends Record<string, unknown>>(
    run: (values: T) => Promise<{ failed: number }>
  ) =>
  (values: T, _rest?: string[]) =>
    runLockedStep(() => run(values));

/** Prints a read command's answer; no answer (arguments missing) prints help and exits 2. */
async function printed(
  answer: Promise<string | Record<string, unknown> | null> | string | null,
  cmd: Command
) {
  const read = await answer;
  const text =
    read !== null && typeof read === "object"
      ? JSON.stringify(read, null, 1)
      : read;
  if (!text) {
    cmd.outputHelp({ error: true });
    return 2;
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

function addProcessingStepCommand(
  parent: Command,
  entry: ProcessingStep,
  slot: ExitSlot
) {
  const sub = parent.command(entry.name).description(entry.description);
  for (const opt of entry.cliOptions ?? []) {
    sub.option(opt.flags, opt.description);
  }
  sub.action(
    setExit(slot, async (opts: ProcessingStepOptions) => {
      if (entry.name === "index") {
        await entry.run(stepContext());
        return 0;
      }
      if (entry.noLock) {
        console.log(
          JSON.stringify(
            await entry.run(stepContext(), { from: opts.from, to: opts.to })
          )
        );
        return 0;
      }
      return runLockedStep(
        () =>
          entry.run(stepContext(), {
            again: opts.again,
            days: opts.days,
            force: Boolean(opts.force),
            from: opts.from,
            only: opts.only,
            publishUnits: entry.name === "episodes",
            rebuild: opts.rebuild,
            to: opts.to,
          }) as Promise<{ failed: number }>
      );
    })
  );
}

/** Builds the `memory` Commander command tree (zero options on `memory` itself). */
export function buildMemoryCommand(slot: ExitSlot): Command {
  const memory = new Command("memory").description(
    "The memory pipeline and its read path"
  );

  for (const entry of PROCESSING_STEPS) {
    if (entry.cli) {
      addProcessingStepCommand(memory, entry, slot);
    }
  }

  memory
    .command("answer-decision")
    .description("Record his answer to an open decision")
    .argument("<ref>", "decision ref")
    .argument("<option>", "chosen option")
    .argument("[note...]", "optional note")
    .option("--person <id>", "person ref for a name decision")
    .action(
      setExit(
        slot,
        (
          ref: string,
          option: string,
          note: string[],
          opts: { person?: string }
        ) =>
          json(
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
                    person: opts.person,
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
      )
    );

  memory
    .command("area")
    .description("Read an area page")
    .argument("<id...>", "area id")
    .action(
      setExit(slot, (rest: string[], _o: unknown, cmd: Command) =>
        printed(area(words(rest)), cmd)
      )
    );

  memory
    .command("changes")
    .description("Read the memory change feed")
    .option("--types <a,b>", "comma-separated change types")
    .option("--about <ref>", "filter by subject ref")
    .option("--run <r>", "filter by run id")
    .option("--since <iso>", "changes since ISO instant")
    .option("--cursor <c>", "pagination cursor")
    .option("--limit <n>", "maximum rows")
    .action(
      setExit(
        slot,
        (v: {
          about?: string;
          cursor?: string;
          limit?: string;
          run?: string;
          since?: string;
          types?: string;
        }) =>
          json(
            changeFeed({
              ...v,
              limit: count(v.limit),
              types: list(v.types),
            })
          )
      )
    );

  memory
    .command("chats")
    .description("Read chats by person or chat id")
    .option("--who <name|handle>", "person name or handle")
    .option("--chat <id>", "chat id")
    .option("--from <day>", "start day (YYYY-MM-DD)")
    .option("--to <day>", "end day (YYYY-MM-DD)")
    .option("--before <instant>", "before ISO instant")
    .action(
      setExit(
        slot,
        (
          v: {
            before?: string;
            chat?: string;
            from?: string;
            to?: string;
            who?: string;
          },
          cmd: Command
        ) => printed(chatsOf(v), cmd)
      )
    );

  memory
    .command("correct")
    .description("Append a correction JSON line to memory/corrections.jsonl")
    .argument("<json...>", "correction JSON")
    .action(
      setExit(slot, async (rest: string[], _o: unknown, cmd: Command) => {
        try {
          const said = await recordHisCorrection(JSON.parse(rest.join(" ")));
          console.log(`recorded ${said.kind} in memory/corrections.jsonl`);
          return 0;
        } catch (e) {
          console.error((e as Error).message);
          cmd.outputHelp({ error: true });
          return 2;
        }
      })
    );

  memory
    .command("day")
    .description("Read a local day")
    .argument("<date>", "day (YYYY-MM-DD)")
    .action(
      setExit(slot, (date: string, _o: unknown, cmd: Command) =>
        printed(isDay(date) ? day(date) : null, cmd)
      )
    );

  memory
    .command("decisions")
    .description("List open decisions waiting on his word")
    .action(
      setExit(slot, async () => {
        console.log(decisionsText(await openDecisionsNow()));
        return 0;
      })
    );

  memory
    .command("delete")
    .description("Preview or apply a memory deletion JSON request")
    .argument("<json...>", "deletion JSON")
    .option("--dry", "preview only")
    .action(
      setExit(
        slot,
        async (rest: string[], opts: { dry?: boolean }, cmd: Command) => {
          try {
            const said = JSON.parse(rest.join(" "));
            console.log(
              JSON.stringify(
                await deleteFromMemoryAndTodoItems(
                  opts.dry ? { ...said, confirm: undefined } : said
                ),
                null,
                1
              )
            );
            return 0;
          } catch (e) {
            console.error((e as Error).message);
            cmd.outputHelp({ error: true });
            return 2;
          }
        }
      )
    );

  memory
    .command("fetch")
    .description("Open a memory ref by id")
    .argument("<id>", "ref id")
    .option("--from-turn <n>", "start turn index")
    .option("--limit <n>", "maximum lines/turns")
    .option("--at <instant>", "start instant")
    .option("--until <instant>", "end instant")
    .action(
      setExit(
        slot,
        (
          id: string,
          v: {
            at?: string;
            fromTurn?: string;
            limit?: string;
            until?: string;
          },
          cmd: Command
        ) =>
          printed(
            openById(
              id,
              count(v.fromTurn),
              count(v.limit),
              readPeopleAndOrganizations,
              readsOnce(readPublishedMeeting),
              { at: v.at, until: v.until }
            ),
            cmd
          )
      )
    );

  memory
    .command("look-at")
    .description("Run the matter observer on matter ids or moves")
    .argument("[ids...]", "matter ids")
    .option("--moves", "look at moves")
    .option("--limit <n>", "maximum matters")
    .option("--parallel <n>", "parallel calls")
    .action(
      setExit(
        slot,
        (
          rest: string[],
          v: { limit?: string; moves?: boolean; parallel?: string },
          cmd: Command
        ) => {
          if (rest.length === 0 && !v.moves) {
            cmd.outputHelp({ error: true });
            return 2;
          }
          return json(
            lookAt(rest, {
              limit: count(v.limit),
              moves: Boolean(v.moves),
              parallel: count(v.parallel),
            })
          );
        }
      )
    );

  memory
    .command("matter-situations")
    .description("Write matter situations")
    .action(
      setExit(slot, () =>
        runLockedStep(async () => matterSituations(await readPeople()))
      )
    );

  memory
    .command("mentions")
    .description("Count kept mentions by placement proof")
    .action(
      setExit(slot, async () => {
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
      })
    );

  memory
    .command("nightly")
    .description("Run the nightly processing tick")
    .option("--days <n>", "window in days")
    .option("--force", "skip schedule guard")
    .action(
      setExit(slot, (v: { days?: string; force?: boolean }) =>
        nightly(Number(v.days ?? DAYS), v.force)
      )
    );

  memory
    .command("observation")
    .description("Read one observation by id")
    .argument("[id]", "observation id", "")
    .action(setExit(slot, (id: string) => json(readObservation(id))));

  memory
    .command("person")
    .description("Read people and organizations")
    .argument("[name...]", "person or organization name")
    .option("--before <day>", "before day (YYYY-MM-DD)")
    .option("--part <part>", "read part")
    .option("--span <span>", "year/month span or skipped accounts")
    .action(
      setExit(
        slot,
        (
          rest: string[],
          v: { before?: string; part?: string; span?: string },
          cmd: Command
        ) =>
          printed(readPeopleAndOrganizations(words(rest) || undefined, v), cmd)
      )
    );

  memory
    .command("places")
    .description("Read places and stays")
    .option("--at <instant|date>", "at instant or date")
    .option("--place <name>", "place name")
    .option("--latitude <n>", "latitude")
    .option("--longitude <n>", "longitude")
    .option("--radius <m>", "radius in meters")
    .option("--from <day>", "start day (YYYY-MM-DD)")
    .option("--to <day>", "end day (YYYY-MM-DD)")
    .action(
      setExit(
        slot,
        (
          v: {
            at?: string;
            from?: string;
            latitude?: string;
            longitude?: string;
            place?: string;
            radius?: string;
            to?: string;
          },
          cmd: Command
        ) =>
          printed(
            placesOf({
              ...v,
              latitude: count(v.latitude),
              longitude: count(v.longitude),
              radiusM: count(v.radius),
            }),
            cmd
          )
      )
    );

  memory
    .command("rule-matches")
    .description("Apply a recorded rule to open matters in a measured copy")
    .argument("<instruction...>", "instruction JSON")
    .action(
      setExit(slot, (rest: string[], _o: unknown, cmd: Command) => {
        if (!isMeasuredCopy()) {
          cmd.outputHelp({ error: true });
          return 2;
        }
        return json(
          applyRuleToOpenMatters(
            OwnerInstruction.parse(JSON.parse(words(rest)))
          )
        );
      })
    );

  memory
    .command("runs")
    .description("Read processing run logs")
    .option("--steps <a,b>", "comma-separated steps")
    .option("--cursor <c>", "pagination cursor")
    .option("--limit <n>", "maximum rows")
    .action(
      setExit(slot, (v: { cursor?: string; limit?: string; steps?: string }) =>
        json(
          runs({
            cursor: v.cursor,
            limit: count(v.limit),
            steps: list(v.steps),
          })
        )
      )
    );

  memory
    .command("search")
    .description("Search memory")
    .argument("<words...>", "search query")
    .option("--from <day>", "start day (YYYY-MM-DD)")
    .option("--to <day>", "end day (YYYY-MM-DD)")
    .action(
      setExit(
        slot,
        (rest: string[], v: { from?: string; to?: string }, cmd: Command) =>
          printed(search(words(rest), v), cmd)
      )
    );

  memory
    .command("source-use")
    .description("Show daily cost per source")
    .option("--days <n>", "days to aggregate")
    .option("--json", "output JSON")
    .action(
      setExit(slot, (v: { days?: string; json?: boolean }, cmd: Command) => {
        const days = count(v.days) ?? 7;
        if (
          !(Number.isInteger(days) && days >= 1 && days <= MAX_SOURCE_USE_DAYS)
        ) {
          cmd.outputHelp({ error: true });
          return 2;
        }
        return v.json
          ? json(readSourceUse(days))
          : printed(
              readSourceUse(days).then((u) => sourceUseText(u, days)),
              cmd
            );
      })
    );

  memory
    .command("status")
    .description("Show Life status JSON")
    .action(setExit(slot, () => json(lifeStatus())));

  memory
    .command("sweep-matters")
    .description("Write matter wait checks for a measured copy")
    .argument("<out>", "output path")
    .requiredOption("--only <ids>", "comma-separated matter ids")
    .option("--defer <ids>", "comma-separated deferred ids")
    .action(
      setExit(slot, (out: string, v: { defer?: string; only: string }) =>
        json(writeWaitChecks(out, list(v.only) ?? [], list(v.defer)))
      )
    );

  memory
    .command("topics")
    .description("List or read topics")
    .argument("[tag...]", "topic tag")
    .option("--person <id>", "person ref")
    .action(
      setExit(slot, (rest: string[], v: { person?: string }, cmd: Command) =>
        printed(topicsOf(words(rest) || undefined, v.person), cmd)
      )
    );

  return memory;
}

export function memoryCommand(args: string[]): Promise<number> {
  return runCommander(buildMemoryCommand, args);
}
