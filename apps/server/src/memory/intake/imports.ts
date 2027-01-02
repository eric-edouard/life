import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { digest } from "../../core/hash";
import { hold, release } from "../../core/lock";
import { OWNER_DATA_DIR } from "../../core/paths";
import { readBackfillEngine } from "../../core/settings";
import { llmFor } from "../../models/llm";
import { isPromptVersion } from "../../models/prompt-parts";
import type { MadeBy } from "../../records/fields";
import type { Imported } from "../../records/imported";
import type {
  Descriptor,
  ExportContext,
  ExportConversation,
  ExportDoor,
  KeptExport,
  OpenZip,
} from "../../sources/shared/contract";
import { loadTruth } from "../identity/read-truth";
import { meContext } from "../runs/model-context";
import { begin, checkedEntries, chunks, inBatches, readsOf } from "../runs/run";
import { historyLimitOf, spareQuota } from "../runs/schedule";
import { localDate, wall, wallClockAt } from "../time/zone-store";
import { describeFiles } from "../units/message-files";
import { readJudgments, readKeptConversations } from "../units/read-units";
import { SOURCES } from "../units/sources";
import { clip } from "../units/units";
import { ownerNamesOf } from "./arrival-intake";
import { recordImported } from "./record-imported";

/** What a run that spends waits on: the host passes its `spendGuard`; the reserve alone by default. */
type SpendGuard = (engine?: Engine) => Promise<void>;

// `bun life import <path> [--dry]`: the one door for an export of his, routed to the source whose export it is
// (`ExportDoor`, `sources/shared/contract.ts`). His claude.ai or ChatGPT export (~/Life/docs/claude-import-scope-2026-10-21.md),
// a newer one too. The export is kept in his data as a copy of its own (`sources/assistants/assistants.ts`), never replacing or
// merging an older one, and each conversation is judged by the fast model from the start of his messages: about his
// life, or only work with the assistant (memory/imported.jsonl). It is judged again only when what the model reads of
// it changed. The kept ones are a source like any other: collection makes their older days searchable without
// historical model work.

const IMPORT_KEEP_PROMPT = "import-keep.v1";
const PER_CALL = 10;
/** What the model reads of a conversation: its title and the start of his messages. */
const GIST = 3000;

const gist = (c: ExportConversation, isKept: (text: string) => boolean) =>
  clip(
    c.messages
      .filter((m) => isKept(m.text))
      .map((m) => m.text)
      .join("\n"),
    GIST
  );

/** What the model reads of a conversation, as a hash: it is judged again when this changes. */
const gistHash = (c: ExportConversation, isKept: (text: string) => boolean) =>
  digest("sha256", `${c.title}\n${gist(c, isKept)}`, 12);

/** What an import would read: conversations, his kept messages, their days, and what the judging would read. */
export function summaryOf(
  all: number,
  conversations: ExportConversation[],
  isKept: (text: string) => boolean = () => true
) {
  const messages = conversations.flatMap((c) => c.messages);
  const days = [...new Set(messages.map((m) => localDate(m.at)))].sort();
  return {
    calls: Math.ceil(conversations.length / PER_CALL),
    chars: messages.reduce((n, m) => n + m.text.length, 0),
    conversations: { all, kept: conversations.length },
    days: days.length,
    from: days[0],
    gistChars: conversations.reduce((n, c) => n + gist(c, isKept).length, 0),
    messages: messages.length,
    to: days.at(-1),
  };
}

const Entry = z.object({
  id: z.string(),
  keep: z.boolean(),
  why: z.string().min(1),
});

/**
 * The model's reply for one call: a line for each conversation asked about (`asked`: its id and the hash of what the
 * model read), once; anything else is counted invalid.
 */
export function parseJudged(
  reply: unknown,
  asked: Map<string, string>,
  ctx: { at: string; madeBy: MadeBy; source: string }
) {
  const list = z
    .object({ conversations: z.array(z.unknown()) })
    .parse(reply).conversations;
  const { entries, invalid } = checkedEntries(
    list,
    Entry,
    (e) => e.id,
    (id) => asked.has(id)
  );
  const records = entries.map((e): Imported => ({
    at: ctx.at,
    conversation: `${ctx.source}:${e.id}`,
    hash: asked.get(e.id),
    keep: e.keep,
    madeBy: ctx.madeBy,
    schemaVersion: 1,
    why: clip(e.why, 300),
  }));
  return { invalid, records };
}

function judgeableDoorOf(folder: string) {
  const source = SOURCES.find(
    (s) => s.exports?.judgeable !== undefined && s.exports.isExport(folder)
  );
  if (!source?.exports?.judgeable) {
    throw new Error(`${folder} is not a judgeable assistant export`);
  }
  return { judgeable: source.exports.judgeable, source };
}

/**
 * What importing an export would do: its conversations as the memory would read them after (`merged`, each at its
 * latest version), the ones whose latest version it changes (`changed`, with the version before), and the ones due a
 * judgment (`due`): never judged, or what the model reads of them changed since. A line from before `hash` stands for
 * the conversation's first version.
 */
function planOf(folder: string) {
  const { judgeable, source } = judgeableDoorOf(folder);
  const built = judgeable.plan(folder);
  const isKept = judgeable.isKeptText;
  return {
    ...built,
    // Recomputed after the judging, from the lines it wrote.
    due: () => {
      const judgments = readJudgments();
      return built.merged.filter((c) => {
        const judged = judgments.get(`${built.source}:${c.id}`);
        const line =
          judged && isPromptVersion(judged.madeBy.prompt, IMPORT_KEEP_PROMPT)
            ? judged
            : undefined;
        const v = built.after.get(c.id);
        if (v === undefined) {
          return false;
        }
        if (!line) {
          return true;
        }
        if (typeof line.hash === "string" && line.hash !== "") {
          return line.hash !== gistHash(v.latest, isKept);
        }
        return (
          v.first !== v.latest &&
          gistHash(v.first, isKept) !== gistHash(v.latest, isKept)
        );
      });
    },
    isKept,
    label: source.label,
  };
}

/** The UTC days of a conversation's kept messages. */
const utcDaysOf = (
  c: ExportConversation | undefined,
  isKept: (text: string) => boolean
) =>
  (c?.messages ?? []).flatMap((m) =>
    isKept(m.text) ? [wall(m.at, "UTC").day] : []
  );

/** The days to collect once an import's judging is over: those of the conversations it changes or judges, in order. */
const daysToCollectOf = (
  { changed, isKept }: Pick<ReturnType<typeof planOf>, "changed" | "isKept">,
  due: ExportConversation[]
) =>
  [
    ...new Set([
      ...changed.flatMap((c) => [
        ...utcDaysOf(c.before, isKept),
        ...utcDaysOf(c.now, isKept),
      ]),
      ...due.flatMap((c) => utcDaysOf(c, isKept)),
    ]),
  ].sort();

/**
 * What importing `folder` would bring, before anything is kept or read by a model: the conversations new or changed in
 * it (`new`), the ones Life already has (`known`), the ones to judge (`due`), how much text judging them reads and the
 * first and last day to collect after it (`days`).
 */
export function readImportCounts(folder: string) {
  const plan = planOf(folder);
  const due = plan.due();
  const changed = plan.isHeld ? [] : plan.changed.map((c) => c.now);
  const fresh = new Set([...changed, ...due].map((c) => c.id));
  const added = plan.merged.filter((c) => fresh.has(c.id)).length;
  const { calls, gistChars } = summaryOf(plan.after.size, due, plan.isKept);
  const days = daysToCollectOf(plan, due);
  return {
    calls,
    days: { from: days[0], to: days.at(-1) },
    due: due.length,
    gistChars,
    known: plan.merged.length - added,
    new: added,
  };
}

/** Keeps the export in `folder` as a copy of its own, unjudged, unless these very bytes are kept already. */
export const keepJudgeableExport = (folder: string) =>
  judgeableDoorOf(folder).judgeable.plan(folder).keep();

/**
 * Keeps the export as a copy of its own (unless these very bytes are kept already) and judges each conversation due.
 * Collection covers the days of the conversations it changed or judged again.
 */
async function importJudged(
  folder: string,
  guard: SpendGuard,
  onLeft: (left: number) => void
) {
  const plan = planOf(folder);
  const { isKept, label, source } = plan;
  const engine = llmFor("fast", readBackfillEngine()).engine;
  await guard(engine);
  plan.keep();
  const step = await begin(
    "import",
    "fast",
    { prompt: IMPORT_KEEP_PROMPT, source },
    engine
  );
  const due = plan.due();
  const ctx = {
    at: step.now.toISOString(),
    madeBy: step.madeBy(IMPORT_KEEP_PROMPT),
    source,
  };
  const context = meContext(await loadTruth());
  let invalid = 0;
  let left = due.length;
  onLeft(left);
  // One bad call costs only its conversations: they are asked again on the next run.
  await inBatches(
    chunks(due, PER_CALL),
    step,
    async (batch, dir) => {
      await guard(engine);
      await step.attempt(async () => {
        const json = await step.ask({
          context,
          dir,
          input: {
            assistant: label,
            conversations: batch.map((c) => ({
              id: c.id,
              text: gist(c, isKept),
              title: c.title,
            })),
          },
          prompt: IMPORT_KEEP_PROMPT,
          reads: readsOf(batch.map((c) => ({ source, unit: c.id }))),
        });
        const checked = parseJudged(
          json,
          new Map(
            batch.flatMap((c): [string, string][] => {
              const entry = plan.after.get(c.id);
              return entry === undefined
                ? []
                : [[c.id, gistHash(entry.latest, isKept)]];
            })
          ),
          ctx
        );
        // Written as each call ends: a stopped run resumes from them.
        recordImported(checked.records);
        invalid += checked.invalid;
        left -= checked.records.length;
        onLeft(left);
      });
    },
    historyLimitOf(engine)
  );
  // Model eligibility counts kept conversations; search collects every pruned owner message.
  const keptKeys = readKeptConversations();
  const days = daysToCollectOf(plan, due);
  return step.end({
    asked: due.length,
    invalid,
    kept: plan.merged.filter((c) => keptKeys.has(`${source}:${c.id}`)).length,
    read: summaryOf(plan.after.size, plan.merged, isKept),
    source,
    units: { days: days.length, from: days[0], to: days.at(-1) },
    // A conversation a failed call left unjudged reads as not kept: the same import retries it.
    unjudged: plan.due().length,
  });
}

type Exportable = Descriptor & { exports: ExportDoor };

/** The source whose export `path` is (its door's `isExport`), or none. Structured exports win over WhatsApp's broad `.txt` match. */
export const exportSourceOf = (path: string) => {
  const matches = SOURCES.filter((s): s is Exportable =>
    Boolean(s.exports?.isExport(path))
  );
  return matches.find((s) => s.name !== "whatsapp") ?? matches[0];
};

/** Extracts a non-assistant zipped export (e.g. WhatsApp `.zip`) via the registered source doors, or returns `null`. */
export async function extractZipExport(
  zipPath: string,
  intoDir: string,
  opts: { maxBytes?: number; openZip: OpenZip }
): Promise<{ path: string; source: Exportable } | null> {
  for (const s of SOURCES) {
    const door = s.exports;
    if (!door?.extractZip) {
      continue;
    }
    const extracted = await door.extractZip(zipPath, intoDir, opts);
    if (extracted !== null) {
      return { path: extracted, source: { ...s, exports: door } };
    }
  }
  return null;
}

export const NOT_AN_EXPORT =
  "That is no export Life reads: a claude.ai or ChatGPT export, an Instagram export (unzipped), a WhatsApp chat's .zip or .txt (or the folder holding it), or a Life export. Nothing was kept.";

/** What a door reads an export with: his names in truth/ for his own side (none before `init`: a dry run needs no Life), and Life's zone now. */
export const exportContextNow = async (): Promise<ExportContext> => ({
  atWall: wallClockAt(clock().toISOString()),
  ownerNames: existsSync(join(OWNER_DATA_DIR, "truth", "people.yaml"))
    ? ownerNamesOf(await loadTruth())
    : [],
});

/** Whether importing a source's export reaches memory now (judged, or its files described, then collected), so it runs as a step; else it is only kept, for its source's own reader. */
export const isMemoryImport = (source: Exportable) =>
  source.imported === true || source.exports.filesOf !== undefined;

/** `import <path> --dry` of an export no model judges: what importing it would bring, printed, nothing kept; exit 2 when Life can't read its shape. */
export async function dryImportFolder(path: string, source: Exportable) {
  const { dry } = source.exports;
  if (!dry) {
    throw new Error(`${source.label} has no dry run`);
  }
  const counted = dry(path, await exportContextNow());
  process.stdout.write(`${JSON.stringify(counted.counts)}\n`);
  return counted.isUnreadable ? 2 : 0;
}

/**
 * Keeps an export as its source's door does, as the archive's one writer while it writes there (describing and
 * collecting need no archive lock, and the archiver must not wait on them), and prints what it says.
 */
export async function keepExport(
  path: string,
  source: Exportable,
  ctx?: ExportContext
) {
  const door = source.exports;
  const context = ctx ?? (await exportContextNow());
  if (door.writesArchive) {
    await hold("archive");
  }
  let done: KeptExport;
  try {
    done = door.keep(path, context);
  } finally {
    if (door.writesArchive) {
      release("archive");
    }
  }
  if (typeof done.message === "string" && done.message !== "") {
    (done.isRefused ? process.stderr : process.stdout).write(
      `${done.message}\n`
    );
  }
  return done;
}

/**
 * `import <path>` of an export that reaches memory (`isMemoryImport`): an assistant's is judged; another is kept, then
 * the files it brought described (the historical collection that follows is model-free and leaves old files as tags).
 * Collection covers the export's days, whatever this run added: the same import again describes and collects what a
 * stopped one left.
 */
export async function importFolder(
  path: string,
  source: Exportable | undefined = exportSourceOf(path),
  guard: SpendGuard = async (engine) => {
    await spareQuota(engine);
  },
  /** Told how many conversations are still to judge: as the judging starts, and after each call. */
  onLeft: (left: number) => void = () => undefined
) {
  if (!source) {
    throw new Error(NOT_AN_EXPORT);
  }
  if (source.imported === true) {
    return await importJudged(path, guard, onLeft);
  }
  const ctx = await exportContextNow();
  const engine = llmFor("fast", readBackfillEngine()).engine;
  await guard(engine);
  const done = await keepExport(path, source, ctx);
  const { filesOf } = source.exports;
  if (
    !(
      filesOf &&
      typeof done.first === "string" &&
      done.first !== "" &&
      typeof done.last === "string" &&
      done.last !== ""
    )
  ) {
    return { ...done.counts, failed: done.isRefused ? 1 : 0, units: undefined };
  }
  const described = await describeFiles(filesOf(new Date(done.first)), {
    engine,
    guard: historyLimitOf(engine) ? () => guard(engine) : undefined,
  });
  return {
    ...done.counts,
    described: described.described,
    failed: described.failed,
    units: {
      from: wall(done.first, "UTC").day,
      to: wall(done.last, "UTC").day,
    },
  };
}
