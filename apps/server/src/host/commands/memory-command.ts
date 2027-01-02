import { Command } from "commander";

import { readOpenQuestionFromStore } from "../../agent-service-reads/open-questions";
import { readThreadVisualFromStore } from "../../agent-service-reads/thread-reads";
import { clock, isMeasuredCopy } from "../../core/clock";
import { readsOnce } from "../../memory/lookups/find-refs";
import { readChatsPage } from "../../memory/lookups/words";
import { OwnerInstruction } from "../../memory/matters/instructions";
import { matterOpsOf } from "../../memory/matters/matter-controls";
import { applyRuleToOpenMatters } from "../../memory/matters/matter-direct";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { lookAtOwnerSteps } from "../../memory/observer/matter-sweep";
import {
  OwnerAnswerInput,
  ownerRequestsText,
} from "../../memory/owner-requests/defer-owner-request";
import { TYPED_ANSWER_REFUSAL } from "../../memory/owner-requests/request-submission";
import { isOwnerComposedMessage } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { readPlacesVisited } from "../../memory/people/read-people";
import { changeFeed, readObservation } from "../../memory/reads/changes";
import {
  area,
  day,
  openById,
  readSourceUse,
  sourceUseText,
  topicsOf,
} from "../../memory/reads/memory-holdings";
import { runs } from "../../memory/runs/run-log";
import { nightLocked } from "../../memory/store/memory-lock";
import { isDay } from "../../memory/time/zone-time";
import { DAYS } from "../../memory/units/gather";
import { deleteFromMemoryAndTodoItems } from "../acts/deletion-door";
import { spendGuard } from "../health/spending";
import { prepareFirstMessage } from "../life-thread/first-message";
import { deletionThreadReads } from "../life-thread/life-thread";
import { recordHisCorrection } from "../matters/correct-matter";
import { readPeopleAndOrganizations } from "../matters/matter-rows";
import { hostObserverReaders } from "../matters/observer-readers";
import { readMentionSummary } from "../night/mentions-read";
import type {
  ProcessingStep,
  ProcessingStepOptions,
} from "../night/processing-steps";
import { PROCESSING_STEPS, stepContext } from "../night/processing-steps";
import {
  readOpenRequestForOwner,
  readOpenRequests,
} from "../open-requests/open-requests";
import { readPublishedMeeting } from "../outputs/appointments-calendar";
import { searchFor } from "../search/search-worker";
import { changeSetting } from "../settings/settings-gate";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";
import { asked, lookAt, writeWaitChecks } from "./matter-look-commands";
import { runNightlyCommand } from "./nightly-command";
import { rebuildDerived } from "./rebuild-derived";

// The memory command line (`bun life memory …`): Commander subcommands auto-registered from `PROCESSING_STEPS`,
// beside the memory read and correction subcommands.

const writeOut = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const writeErr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const hasFailed = (summary: unknown): boolean =>
  typeof summary === "object" &&
  summary !== null &&
  "failed" in summary &&
  Number(summary.failed) > 0;

/** A step command under memory's lock: prints the summary JSON; non-zero exit if locked out or anything failed. */
async function runLockedStep(run: () => Promise<unknown>): Promise<0 | 1> {
  const summary = await nightLocked(run);
  if (summary === null || summary === undefined) {
    return 1;
  }
  writeOut(JSON.stringify(summary));
  return hasFailed(summary) ? 1 : 0;
}

async function printed(
  answer: Promise<string | Record<string, unknown> | null> | string | undefined,
  cmd: Command
): Promise<0 | 2> {
  const read = await answer;
  const text =
    read !== null && typeof read === "object"
      ? JSON.stringify(read, undefined, 1)
      : read;
  if (text === undefined || text === null || text === "") {
    cmd.outputHelp({ error: true });
    return 2;
  }
  writeOut(text);
  return 0;
}

async function json(answer: Promise<unknown>): Promise<0 | 1> {
  try {
    writeOut(JSON.stringify(await answer, undefined, 1));
    return 0;
  } catch (e) {
    writeErr(errorMessageOf(e));
    return 1;
  }
}

const list = (v?: string): string[] | undefined =>
  v?.split(",").filter(Boolean);
const words = (rest: string[]): string => rest.join(" ").trim();
const count = (n?: string): number | undefined =>
  n === undefined ? undefined : Number(n);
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
  histories: { cliOptions: ["--from <month>", "--force"], spendsOnCli: true },
  personas: { spendsOnCli: true },
  appointments: { spendsOnCli: true },
  closeness: { spendsOnCli: true },
  "communication-styles": { spendsOnCli: true },
  "contact-people": {},
  "conversation-summaries": {
    spendsOnCli: true,
    cliOptions: ["--from <day>", "--force"],
  },
  episodes: {
    spendsOnCli: true,
    cliOptions: WINDOW_OPTS,
    cliPublishUnits: true,
  },
  "exchange-counts": {},
  "exchange-reads": {
    spendsOnCli: true,
    cliOptions: ["--days <n>", "--force"],
  },
  extract: { spendsOnCli: true, cliOptions: WINDOW_OPTS },
  "hear-voice-notes": {
    spendsOnCli: true,
    cliOptions: RANGE_OPTS,
    noLock: true,
  },
  "historical-units": { cliOptions: RANGE_OPTS },
  index: { cliSilent: true, noLock: true },
  pages: { spendsOnCli: true, cliOptions: ["--only <id>", "--rebuild"] },
  passages: { cliOptions: RANGE_OPTS },
  "project-situations": { spendsOnCli: true },
  "recorded-days": {},
  situations: { spendsOnCli: true },
  "voice-naming": {
    spendsOnCli: true,
    cliOptions: ["--from <day>", "--force", "--again"],
  },
};

function addProcessingStepCommand(
  parent: Command,
  entry: ProcessingStep,
  slot: ExitSlot,
  adapter: ProcessingCommand
): void {
  addSub(
    parent,
    entry.name,
    slot,
    async (opts: ProcessingStepOptions) => {
      if (adapter.spendsOnCli === true) {
        await spendGuard(opts.engine);
      }
      if (adapter.cliSilent === true) {
        await entry.run(stepContext());
        return 0;
      }
      if (adapter.noLock === true) {
        writeOut(
          JSON.stringify(
            await entry.run(stepContext(), { from: opts.from, to: opts.to })
          )
        );
        return 0;
      }
      return await runLockedStep(
        async () =>
          await entry.run(stepContext(), {
            again: opts.again,
            days: opts.days,
            force: Boolean(opts.force),
            from: opts.from,
            only: opts.only,
            publishUnits: adapter.cliPublishUnits,
            rebuild: opts.rebuild,
            refuseWhenOff: true,
            to: opts.to,
          })
      );
    },
    { options: adapter.cliOptions }
  );
}

/** Builds the `memory` Commander command tree (zero options on `memory` itself). */
function buildMemoryCommand(slot: ExitSlot): Command {
  const m = new Command("memory");
  for (const entry of PROCESSING_STEPS) {
    const adapter = PROCESSING_COMMANDS[entry.name];
    if (adapter) {
      addProcessingStepCommand(m, entry, slot, adapter);
    }
  }

  // What Life would say first now: a dry run, so nothing is kept for his next opening and no lock is taken.
  addSub(m, "first-message", slot, async () => {
    await spendGuard();
    return await json(prepareFirstMessage(clock(), true));
  });
  addSub(
    m,
    "answer-request-for-owner <ref> <option> [note...]",
    slot,
    (
      ref: string,
      option: string,
      note: string[],
      opts: { person?: string; version?: string }
    ) =>
      json(
        Promise.try(() => {
          const parsed = OwnerAnswerInput.parse({
            ...(opts.version === undefined
              ? {}
              : { cardVersion: opts.version }),
            ...(words(note) ? { note: words(note) } : {}),
            options: [option],
            ...(opts.person === undefined ? {} : { person: opts.person }),
          });
          const stored = readAll().get(ref);
          if (stored && isOwnerComposedMessage(stored)) {
            throw new Error(TYPED_ANSWER_REFUSAL);
          }
          return readOpenRequestForOwner(ref).then((ownerRequest) => ({
            ownerRequest,
            parsed,
          }));
        })
          .then(({ ownerRequest, parsed }) =>
            answerRequestForOwner(ownerRequest, parsed, "session", {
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
        writeOut(`recorded ${said.kind} in memory/corrections.jsonl`);
        return 0;
      } catch (e) {
        writeErr(errorMessageOf(e));
        cmd.outputHelp({ error: true });
        return 2;
      }
    }
  );

  addSub(m, "day <date>", slot, (date: string, _o: unknown, cmd: Command) =>
    printed(isDay(date) ? day(date) : undefined, cmd)
  );

  addSub(m, "requests-for-owner", slot, async () => {
    writeOut(ownerRequestsText(await readOpenRequests()));
    return 0;
  });

  addSub(
    m,
    "delete <json...>",
    slot,
    async (rest: string[], opts: { dry?: boolean }, cmd: Command) => {
      try {
        const said: unknown = JSON.parse(rest.join(" "));
        const payload =
          opts.dry === true &&
          typeof said === "object" &&
          said !== null &&
          !Array.isArray(said)
            ? { ...said, confirm: undefined }
            : said;
        writeOut(
          JSON.stringify(
            await deleteFromMemoryAndTodoItems(payload, deletionThreadReads),
            undefined,
            1
          )
        );
        return 0;
      } catch (e) {
        writeErr(errorMessageOf(e));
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
          readsOnce(
            readPublishedMeeting,
            readThreadVisualFromStore,
            readOpenQuestionFromStore
          ),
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
      v: {
        dry?: boolean;
        limit?: string;
        moves?: boolean;
        ownerSteps?: boolean;
        parallel?: string;
      },
      cmd: Command
    ) => {
      if (v.dry === true && v.ownerSteps !== true) {
        cmd.outputHelp({ error: true });
        return 2;
      }
      if (v.ownerSteps === true) {
        return json(
          lookAtOwnerSteps({
            dry: v.dry,
            limit: count(v.limit),
            mayStart: asked,
            // A long dry run cut short still leaves what it found. His words: never outside a dry run.
            ...(v.dry === true && {
              onGroup: (group) => {
                process.stderr.write(`${JSON.stringify(group)}\n`);
              },
            }),
            readers: hostObserverReaders(),
          })
        );
      }
      if (rest.length === 0 && v.moves !== true) {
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
    {
      options: [
        "--moves",
        "--owner-steps",
        "--dry",
        "--limit <n>",
        "--parallel <n>",
      ],
    }
  );

  addSub(m, "mentions", slot, async () => {
    const summary = await readMentionSummary();
    if (!summary) {
      writeErr("no mentions kept yet: the night keeps them");
      return 1;
    }
    writeOut(JSON.stringify(summary));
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

  addSub(m, "observation [id]", slot, (id: string = "") =>
    json(readObservation(id))
  );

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
      printed(searchFor({ range: v, words: words(rest) }), cmd),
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
      return v.json === true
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

export { buildMemoryCommand, PROCESSING_COMMANDS };
