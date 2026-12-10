import { Command } from "commander";
import { isMeasuredCopy } from "../../core/clock";
import { isTypedCard } from "../../memory/decisions/agent-question-lines";
import { readAll } from "../../memory/decisions/agent-question-state";
import { answerDecision } from "../../memory/decisions/answer-decision";
import { AnswerDecisionInput } from "../../memory/decisions/card-version";
import { TYPED_ANSWER_REFUSAL } from "../../memory/decisions/decision-request";
import { decisionsText } from "../../memory/decisions/decisions-text";
import { tiesNow } from "../../memory/identity/ties";
import { OwnerInstruction } from "../../memory/ledger/instructions";
import { applyRuleToOpenMatters } from "../../memory/ledger/rule-matches";
import { lookAt, writeWaitChecks } from "../../memory/matters/matter-sweep";
import { placesOf } from "../../memory/people/places";
import { changeFeed, readObservation } from "../../memory/reads/changes";
import { readsOnce } from "../../memory/reads/find-refs";
import { openById } from "../../memory/reads/open-by-id";
import { area, topicsOf } from "../../memory/reads/read-area-page";
import { day } from "../../memory/reads/read-day";
import { readSourceUse, sourceUseText } from "../../memory/reads/source-use";
import { readChatsPage } from "../../memory/reads/words";
import { runs } from "../../memory/runs/run-log";
import { locked } from "../../memory/store/memory-lock";
import { isDay } from "../../memory/time/zone-time";
import { DAYS } from "../../memory/units/gather";
import { deleteFromMemoryAndTodoItems } from "../acts/deletion-door";
import { openDecisionOf, openDecisionsNow } from "../cards/inbox";
import { recordHisCorrection } from "../matters/correct-matter";
import { readPeopleAndOrganizations } from "../matters/matter-rows";
import { hostObserverReaders } from "../matters/observer-readers";
import { readMentionSummary } from "../night/mentions-read";
import {
  PROCESSING_STEPS,
  type ProcessingStep,
  type ProcessingStepOptions,
  stepContext,
} from "../night/processing-steps";
import { PROCESSING_STEPS, stepContext } from "../night/processing-steps";
import { readPublishedMeeting } from "../outputs/appointments-calendar";
import { spendGuard } from "../outputs/spending";
import { searchFor } from "../search/search-worker";
import { changeSetting } from "../settings/settings-gate";
import { addSub, type ExitSlot } from "./cli-output";
import { runNightlyCommand } from "./nightly-command";

// The memory command line (`bun life memory …`): Commander subcommands auto-registered from `PROCESSING_STEPS`,
// beside the memory read and correction subcommands.

/** A step command under memory's lock: prints the summary JSON; non-zero exit if locked out or anything failed. */
export async function runLockedStep(run: () => Promise<{ failed: number }>) {
  const summary = await locked(run);
  if (!summary) {
    return 1;
  }
  console.log(JSON.stringify(summary));
  return summary.failed > 0 ? 1 : 0;
}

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
const MAX_SOURCE_USE_DAYS = 90;

interface ProcessingCommand {
  cliOptions?: readonly string[];
  cliPublishUnits?: boolean;
  cliSilent?: boolean;
  noLock?: boolean;
  spendsOnCli?: boolean;
}
const WINDOW_OPTS = ["--days <n>", "--from <day>", "--to <day>"];
const RANGE_OPTS = ["--from <day>", "--to <day>"];
const PROCESSING_COMMANDS: Partial<
  Record<ProcessingStep["name"], ProcessingCommand>
> = {
  appointments: {},
  closeness: {},
  "communication-styles": {},
  "contact-people": {},
  "conversation-summaries": { cliOptions: ["--from <day>", "--force"] },
  episodes: { cliOptions: WINDOW_OPTS, cliPublishUnits: true },
  "exchange-counts": {},
  "exchange-reads": { cliOptions: ["--days <n>", "--force"] },
  extract: { cliOptions: WINDOW_OPTS },
  "hear-voice-notes": { cliOptions: RANGE_OPTS, noLock: true },
  "historical-units": { cliOptions: RANGE_OPTS },
  histories: { cliOptions: ["--from <month>", "--force"] },
  index: { cliSilent: true, noLock: true },
  "matter-situations": {},
  pages: { cliOptions: ["--only <id>", "--rebuild"] },
  passages: { cliOptions: RANGE_OPTS },
  personas: { spendsOnCli: true },
  "project-situations": {},
  "recorded-days": {},
  situations: {},
  "voice-naming": { cliOptions: ["--from <day>", "--force", "--again"] },
};

function addProcessingStepCommand(
  parent: Command,
  entry: ProcessingStep,
  slot: ExitSlot,
  adapter: ProcessingCommand
) {
  addSub(
    parent,
    entry.name,
    slot,
    async (opts: ProcessingStepOptions) => {
      if (adapter.spendsOnCli) {
        await spendGuard(opts.engine);
      }
      if (adapter.cliSilent) {
        await entry.run(stepContext());
        return 0;
      }
      if (adapter.noLock) {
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
            publishUnits: adapter.cliPublishUnits,
            rebuild: opts.rebuild,
            refuseWhenOff: true,
            to: opts.to,
          }) as Promise<{ failed: number }>
      );
    },
    { options: adapter.cliOptions }
  );
}

/** Builds the `memory` Commander command tree (zero options on `memory` itself). */
export function buildMemoryCommand(slot: ExitSlot): Command {
  const m = new Command("memory");
  for (const entry of PROCESSING_STEPS) {
    const adapter = PROCESSING_COMMANDS[entry.name];
    if (adapter) {
      addProcessingStepCommand(m, entry, slot, adapter);
    }
  }

  addSub(
    m,
    "answer-decision <ref> <option> [note...]",
    slot,
    (
      ref: string,
      option: string,
      note: string[],
      opts: { person?: string; version?: string }
    ) =>
      json(
        Promise.try(() => {
          const parsed = AnswerDecisionInput.parse({
            ...(opts.version === undefined
              ? {}
              : { cardVersion: opts.version }),
            ...(words(note) ? { note: words(note) } : {}),
            options: [option],
            ...(opts.person === undefined ? {} : { person: opts.person }),
          });
          const stored = readAll().get(ref);
          if (stored && isTypedCard(stored)) {
            throw new Error(TYPED_ANSWER_REFUSAL);
          }
          return openDecisionOf(ref).then((decision) => ({ decision, parsed }));
        })
          .then(({ decision, parsed }) =>
            answerDecision(decision, parsed, "session", {
              changeSetting: (changes, allowedBy) =>
                changeSetting(changes, allowedBy, "card", { by: "card" }),
            })
          )
          .then(({ done, ref: answered }) => ({ done, ref: answered }))
      ),
    { options: ["--person <id>", "--version <16-hex>"] }
  );

  addSub(m, "area <id...>", slot, (rest: string[], _o: unknown, cmd: Command) =>
    printed(area(words(rest)), cmd)
  );

  addSub(
    m,
    "changes",
    slot,
    (v: Record<string, string | undefined>) =>
      json(changeFeed({ ...v, limit: count(v.limit), types: list(v.types) })),
    {
      options: [
        "--types <a,b>",
        "--about <ref>",
        "--run <r>",
        "--since <iso>",
        "--cursor <c>",
        "--limit <n>",
      ],
    }
  );

  addSub(
    m,
    "chats",
    slot,
    (v: Record<string, string | undefined>, cmd: Command) =>
      printed(readChatsPage(v), cmd),
    {
      options: [
        "--who <name|handle>",
        "--chat <id>",
        "--from <day>",
        "--to <day>",
        "--before <instant>",
      ],
    }
  );

  addSub(
    m,
    "correct <json...>",
    slot,
    async (rest: string[], _o: unknown, cmd: Command) => {
      try {
        const said = await recordHisCorrection(JSON.parse(rest.join(" ")));
        console.log(`recorded ${said.kind} in memory/corrections.jsonl`);
        return 0;
      } catch (e) {
        console.error((e as Error).message);
        cmd.outputHelp({ error: true });
        return 2;
      }
    }
  );

  addSub(m, "day <date>", slot, (date: string, _o: unknown, cmd: Command) =>
    printed(isDay(date) ? day(date) : null, cmd)
  );

  addSub(m, "decisions", slot, async () => {
    console.log(decisionsText(await openDecisionsNow()));
    return 0;
  });

  addSub(
    m,
    "delete <json...>",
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
    },
    { options: ["--dry"] }
  );

  addSub(
    m,
    "fetch <id>",
    slot,
    (id: string, v: Record<string, string | undefined>, cmd: Command) =>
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
      ),
    {
      options: [
        "--from-turn <n>",
        "--limit <n>",
        "--at <instant>",
        "--until <instant>",
      ],
    }
  );

  addSub(
    m,
    "look-at [ids...]",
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
        lookAt(
          rest,
          {
            limit: count(v.limit),
            moves: Boolean(v.moves),
            parallel: count(v.parallel),
          },
          hostObserverReaders()
        )
      );
    },
    { options: ["--moves", "--limit <n>", "--parallel <n>"] }
  );

  addSub(m, "mentions", slot, async () => {
    const summary = await readMentionSummary();
    if (!summary) {
      console.error("no mentions kept yet: the night keeps them");
      return 1;
    }
    console.log(JSON.stringify(summary));
    return 0;
  });

  addSub(
    m,
    "nightly",
    slot,
    (v: { days?: string; force?: boolean }) =>
      runNightlyCommand(Number(v.days ?? DAYS), v.force),
    { options: ["--days <n>", "--force"] }
  );

  addSub(m, "observation [id]", slot, (id = "") => json(readObservation(id)));

  addSub(
    m,
    "person [name...]",
    slot,
    (rest: string[], v: Record<string, string | undefined>, cmd: Command) =>
      printed(readPeopleAndOrganizations(words(rest) || undefined, v), cmd),
    { options: ["--before <day>", "--part <part>", "--span <span>"] }
  );

  addSub(
    m,
    "places",
    slot,
    (v: Record<string, string | undefined>, cmd: Command) =>
      printed(
        readPlacesVisited({
          ...v,
          latitude: count(v.latitude),
          longitude: count(v.longitude),
          radiusM: count(v.radius),
        }),
        cmd
      ),
    {
      options: [
        "--at <instant|date>",
        "--place <name>",
        "--latitude <n>",
        "--longitude <n>",
        "--radius <m>",
        "--from <day>",
        "--to <day>",
      ],
    }
  );

  addSub(
    m,
    "rebuild-derived",
    slot,
    (v: { only?: string }) => json(rebuildDerived(v.only)),
    { options: ["--only <name>"] }
  );

  addSub(
    m,
    "rule-matches <instruction...>",
    slot,
    (rest: string[], _o: unknown, cmd: Command) => {
      if (!isMeasuredCopy()) {
        cmd.outputHelp({ error: true });
        return 2;
      }
      return json(
        applyRuleToOpenMatters(
          OwnerInstruction.parse(JSON.parse(words(rest))),
          matterOpsOf()
        )
      );
    }
  );

  addSub(
    m,
    "runs",
    slot,
    (v: { cursor?: string; limit?: string; steps?: string }) =>
      json(
        runs({ cursor: v.cursor, limit: count(v.limit), steps: list(v.steps) })
      ),
    { options: ["--steps <a,b>", "--cursor <c>", "--limit <n>"] }
  );

  addSub(
    m,
    "search <words...>",
    slot,
    (rest: string[], v: { from?: string; to?: string }, cmd: Command) =>
      printed(
        searchFor({ range: v, reader: { kind: "owner" }, words: words(rest) }),
        cmd
      ),
    { options: ["--from <day>", "--to <day>"] }
  );

  addSub(
    m,
    "source-use",
    slot,
    (v: { days?: string; json?: boolean }, cmd: Command) => {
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
    },
    { options: ["--days <n>", "--json"] }
  );

  addSub(
    m,
    "sweep-matters <out>",
    slot,
    (out: string, v: { defer?: string; only: string }) =>
      json(
        writeWaitChecks(
          out,
          list(v.only) ?? [],
          list(v.defer),
          hostObserverReaders()
        )
      ),
    { options: ["--defer <ids>"], required: ["--only <ids>"] }
  );

  addSub(
    m,
    "topics [tag...]",
    slot,
    (rest: string[], v: { person?: string }, cmd: Command) =>
      printed(topicsOf(words(rest) || undefined, v.person), cmd),
    { options: ["--person <id>"] }
  );

  return m;
}
