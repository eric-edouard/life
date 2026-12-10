import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { clock } from "../core/clock";
import { appendJsonl } from "../core/files";
import { digest } from "../core/hash";
import { hold, release } from "../core/lock";
import type { Engine } from "../core/names";
import { OWNER_DATA_DIR } from "../core/paths";
import { readBackfillEngine } from "../core/settings";
import { isPromptVersion } from "../models/prompt-parts";
import type { MadeBy } from "../records/fields";
import { Imported } from "../records/observation";
import {
  type Conversation,
  copyOf,
  exportCopiesOf,
  FORMATS,
  kept,
  latestVersions,
  pruned,
  readAssistantExport,
} from "../sources/assistants";
import type {
  Descriptor,
  ExportContext,
  ExportDoor,
  KeptExport,
} from "../sources/contract";
import { ownerNamesOf } from "./arrival-intake";
import { IMPORTED, keptConversations, readJudgments } from "./memory-files";
import { describeFiles } from "./message-files";
import { meContext } from "./model-context";
import { loadTruth } from "./read-truth";
import { begin, checkedEntries, chunks, inBatches, readsOf } from "./run";
import { spareQuota } from "./schedule";

/** What a run that spends waits on: the host passes its `spendGuard`; the reserve alone by default. */
type SpendGuard = (engine?: Engine) => Promise<void>;

import { SOURCES, sourceOf } from "./sources";
import { clip } from "./units";
import { localDate, wall, wallClockAt } from "./zones";

// `bun life import <folder> [--dry]`: the one door for an export of his, routed to the source whose export it is
// (`ExportDoor`, `sources/contract.ts`). His claude.ai or ChatGPT export (~/Life/docs/claude-import-scope-2026-10-21.md),
// a newer one too. The export is kept in his data as a copy of its own (`sources/assistants.ts`), never replacing or
// merging an older one, and each conversation is judged by the fast model from the start of his messages: about his
// life, or only work with the assistant (memory/imported.jsonl). It is judged again only when what the model reads of
// it changed. The kept ones are a source like any other: collection makes their older days searchable without
// historical model work.

const IMPORT_KEEP_PROMPT = "import-keep.v1";
const PER_CALL = 10;
/** What the model reads of a conversation: its title and the start of his messages. */
const GIST = 3000;

const gist = (c: Conversation) =>
  clip(
    c.messages
      .filter((m) => kept(m.text))
      .map((m) => m.text)
      .join("\n"),
    GIST
  );

/** What the model reads of a conversation, as a hash: it is judged again when this changes. */
const gistHash = (c: Conversation) =>
  digest("sha256", `${c.title}\n${gist(c)}`, 12);

/** What an import would read: conversations, his kept messages, their days, and what the judging would read. */
export function summaryOf(all: number, conversations: Conversation[]) {
  const messages = conversations.flatMap((c) => c.messages);
  const days = [...new Set(messages.map((m) => localDate(m.at)))].sort();
  return {
    calls: Math.ceil(conversations.length / PER_CALL),
    chars: messages.reduce((n, m) => n + m.text.length, 0),
    conversations: { all, kept: conversations.length },
    days: days.length,
    from: days[0],
    gistChars: conversations.reduce((n, c) => n + gist(c).length, 0),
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
  const records = entries.map(
    (e): Imported => ({
      at: ctx.at,
      conversation: `${ctx.source}:${e.id}`,
      hash: asked.get(e.id),
      keep: e.keep,
      madeBy: ctx.madeBy,
      schemaVersion: 1,
      why: clip(e.why, 300),
    })
  );
  return { invalid, records };
}

const sameMessages = (a: Conversation | undefined, b: Conversation) =>
  a?.messages.length === b.messages.length &&
  b.messages.every(
    (m, i) => m.id === a.messages[i]?.id && m.text === a.messages[i]?.text
  );

/**
 * What importing an export would do: its conversations as the memory would read them after (`merged`, each at its
 * latest version), the ones whose latest version it changes (`changed`, with the version before), and the ones due a
 * judgment (`due`): never judged, or what the model reads of them changed since. A line from before `hash` stands for
 * the conversation's first version.
 */
function planOf(
  source: keyof typeof FORMATS,
  conversations: Conversation[],
  copy: Buffer
) {
  const copies = exportCopiesOf(source);
  const have = copies.find(
    (c) =>
      statSync(c.path).size === copy.length && readFileSync(c.path).equals(copy)
  );
  // Without the copy holding these bytes, so a rerun after a crash plans the same changes again.
  const others = copies.filter((c) => c !== have);
  const before = latestVersions(others);
  const after = latestVersions([
    ...others,
    copyOf(have?.path ?? "", conversations),
  ]);
  const merged = pruned([...after.values()].map((v) => v.latest));
  const changed = [...after]
    .filter(([id, v]) => !sameMessages(before.get(id)?.latest, v.latest))
    .map(([id, v]) => ({ before: before.get(id)?.latest, now: v.latest }));
  return {
    after,
    changed,
    // Recomputed after the judging, from the lines it wrote.
    due: () => {
      const judgments = readJudgments();
      return merged.filter((c) => {
        const judged = judgments.get(`${source}:${c.id}`);
        const line =
          judged && isPromptVersion(judged.madeBy.prompt, IMPORT_KEEP_PROMPT)
            ? judged
            : undefined;
        const v = after.get(c.id) as {
          first: Conversation;
          latest: Conversation;
        };
        if (!line) {
          return true;
        }
        if (line.hash) {
          return line.hash !== gistHash(v.latest);
        }
        return v.first !== v.latest && gistHash(v.first) !== gistHash(v.latest);
      });
    },
    have,
    merged,
  };
}

/** `import --dry`: what importing `folder` would read and judge, and what is new in it; no copy, no model call. */
export function dryRun(folder: string) {
  const { conversations, copy, source } = readAssistantExport(folder);
  const plan = planOf(source, conversations, copy);
  const due = plan.due();
  const words = (c: Conversation | undefined) =>
    new Set(c?.messages.map((m) => `${m.id} ${m.text}`));
  return {
    new: {
      changed: plan.changed.filter((c) => c.before).length,
      conversations: plan.changed.filter((c) => !c.before).length,
      messages: plan.changed.reduce((n, { before, now }) => {
        const had = words(before);
        return (
          n + now.messages.filter((m) => !had.has(`${m.id} ${m.text}`)).length
        );
      }, 0),
    },
    source,
    ...summaryOf(plan.after.size, due),
  };
}

/** The UTC days of a conversation's kept messages. */
const utcDaysOf = (c: Conversation | undefined) =>
  (c?.messages ?? []).flatMap((m) =>
    kept(m.text) ? [wall(m.at, "UTC").day] : []
  );

/**
 * Keeps the export as a copy of its own (unless these very bytes are kept already) and judges each conversation due.
 * Collection covers the days of the conversations it changed or judged again.
 */
async function importJudged(
  folder: string,
  exportContext: ExportContext,
  guard: SpendGuard
) {
  const { conversations, copy, source } = readAssistantExport(folder);
  const plan = planOf(source, conversations, copy);
  const engine = readBackfillEngine();
  await guard(engine);
  if (!plan.have) {
    sourceOf(source).exports?.keep(folder, exportContext);
  }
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
  // One bad call costs only its conversations: they are asked again on the next run.
  await inBatches(chunks(due, PER_CALL), step, (batch, dir) =>
    step.attempt(async () => {
      const json = await step.ask({
        context,
        dir,
        input: {
          assistant: FORMATS[source].label,
          conversations: batch.map((c) => ({
            id: c.id,
            text: gist(c),
            title: c.title,
          })),
        },
        prompt: IMPORT_KEEP_PROMPT,
        reads: readsOf(batch.map((c) => ({ source, unit: c.id }))),
      });
      const checked = parseJudged(
        json,
        new Map(
          batch.map((c) => [
            c.id,
            gistHash((plan.after.get(c.id) as { latest: Conversation }).latest),
          ])
        ),
        ctx
      );
      // Written as each call ends: a stopped run resumes from them.
      appendJsonl(IMPORTED, Imported, checked.records);
      invalid += checked.invalid;
    })
  );
  // Model eligibility counts kept conversations; search collects every pruned owner message.
  const keptKeys = keptConversations();
  const days = [
    ...new Set([
      ...plan.changed.flatMap((c) => [
        ...utcDaysOf(c.before),
        ...utcDaysOf(c.now),
      ]),
      ...due.flatMap(utcDaysOf),
    ]),
  ].sort();
  return step.end({
    asked: due.length,
    invalid,
    kept: plan.merged.filter((c) => keptKeys.has(`${source}:${c.id}`)).length,
    read: summaryOf(plan.after.size, plan.merged),
    source,
    units: { days: days.length, from: days[0], to: days.at(-1) },
    // A conversation a failed call left unjudged reads as not kept: the same import retries it.
    unjudged: plan.due().length,
  });
}

type Exportable = Descriptor & { exports: ExportDoor };

/** The source whose export `path` is (its door's `isExport`), or none. */
export const exportSourceOf = (path: string) =>
  SOURCES.find((s): s is Exportable => Boolean(s.exports?.isExport(path)));

export const NOT_AN_EXPORT =
  "That is no export Life reads: a claude.ai or ChatGPT export, an Instagram export (unzipped), a WhatsApp chat's .txt (or the folder holding it), or a Life export. Nothing was kept.";

/** What a door reads an export with: his names in truth/ for his own side (none before `init`: a dry run needs no Life), and Life's zone now. */
const exportContextNow = async (): Promise<ExportContext> => ({
  atWall: wallClockAt(clock().toISOString()),
  ownerNames: existsSync(join(OWNER_DATA_DIR, "truth", "people.yaml"))
    ? ownerNamesOf(await loadTruth())
    : [],
});

/** Whether importing a source's export reaches memory now (judged, or its files described, then collected), so it runs as a step; else it is only kept, for its source's own reader. */
export const isMemoryImport = (source: Exportable) =>
  Boolean(source.imported || source.exports.filesOf);

/** `import <path> --dry`: what importing it would bring, printed, nothing kept; exit 2 when Life can't read its shape. */
export async function dryImportFolder(path: string, source: Exportable) {
  const { dry } = source.exports;
  if (source.imported || !dry) {
    console.log(JSON.stringify(dryRun(path)));
    return 0;
  }
  const counted = dry(path, await exportContextNow());
  console.log(JSON.stringify(counted.counts));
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
  if (done.message) {
    (done.isRefused ? console.error : console.log)(done.message);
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
  guard: SpendGuard = spareQuota
) {
  if (!source) {
    throw new Error(NOT_AN_EXPORT);
  }
  const ctx = await exportContextNow();
  if (source.imported) {
    return importJudged(path, ctx, guard);
  }
  const engine = readBackfillEngine();
  await guard(engine);
  const done = await keepExport(path, source, ctx);
  const { filesOf } = source.exports;
  if (!(filesOf && done.first && done.last)) {
    return { ...done.counts, failed: done.isRefused ? 1 : 0, units: undefined };
  }
  const described = await describeFiles(filesOf(new Date(done.first)), {
    engine,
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
