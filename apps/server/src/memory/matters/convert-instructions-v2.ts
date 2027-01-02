import { readFileSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { z } from "zod";

import { clock, SECOND } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isAppState } from "../../core/platform";
import { commitMemory } from "../store/commit-memory";
import { locked } from "../store/memory-lock";
import type { Effect } from "./instruction-schemas";
import { EFFECTS } from "./instruction-schemas";
import {
  INSTRUCTIONS,
  OwnerInstruction,
  withInstructionLock,
} from "./instructions";

// One-time conversion of `memory/instructions.jsonl` from v1 (a scope key, one effect of a long list) to v2 (scope in
// words, a code effect only for what code enforces). His yes of 17 Dec 2026, with a backup kept. Life's own start runs it
// (`convertInstructionsAtStart`), or `bun life instructions convert-v2` by hand; then this file, its calls and its
// command are deleted.
// Same line count and order, ids, `at`, `said`, `replaces`, `until` and `via` as they were; a v2 line stays as is.

const TRY_AGAIN_MS = 5 * SECOND;

/** v1's effects that are now words a model follows: what each meant, said before the line's own text. */
const NOW_WORDS: Record<string, string> = {
  catch: "Always catch this topic.",
  handle: "Handle it.",
  intention: "Something to do:",
  out: "Stop handling these matters: stay out of them.",
  prepare: "Prepare it and let me decide.",
  style: "How to talk:",
  suppress: "Stop tracking this topic.",
  tell: "Just tell me; don't act or draft.",
  "what-to-ask": "Stop tracking this topic.",
};

const isCodeEffect = (e: string): e is Effect =>
  (EFFECTS as readonly string[]).includes(e);

const LineV1Schema = z.object({
  alert: z.unknown().optional(),
  at: z.string(),
  effect: z.string().optional(),
  id: z.string(),
  replaces: z.string().optional(),
  said: z.string(),
  schemaVersion: z.literal(1),
  scope: z.string(),
  text: z.string(),
  until: z.string().optional(),
  via: z.literal("tap").optional(),
});

/** A v1 line as stored. */
type LineV1 = z.infer<typeof LineV1Schema>;

/** One v1 line as v2: a code effect keeps its subject key as `about`; any other effect becomes words in `text`. */
export const convertedLineOf = (v1: LineV1): OwnerInstruction => {
  const { alert, effect, schemaVersion: _, scope, text, ...kept } = v1;
  const words = effect !== undefined && !isCodeEffect(effect);
  if (words && NOW_WORDS[effect] === undefined) {
    throw new Error(`${v1.id}: unknown effect ${effect}`);
  }
  return OwnerInstruction.parse({
    ...kept,
    ...(effect !== undefined && isCodeEffect(effect)
      ? {
          effect: {
            about: scope,
            kind: effect,
            ...(alert === undefined ? {} : { spec: alert }),
          },
        }
      : {}),
    schemaVersion: 2,
    scope: scope === "all" ? "everything" : scope,
    text: words ? `${NOW_WORDS[effect]} ${text}` : text,
  });
};

/**
 * The whole file as v2, line for line; throws on any line it can't read, so nothing is written. What follows the last
 * newline is an append cut short: no line yet for any reader, it stays as it is for the next append to set aside.
 */
export const convertedFileOf = (text: string) => {
  const end = text.lastIndexOf("\n") + 1;
  const lines = text
    .slice(0, end)
    .split("\n")
    .filter((l) => l.trim() !== "");
  let changed = 0;
  const out = lines.map((raw, n) => {
    const rawLine: unknown = JSON.parse(raw);
    const version = z
      .object({ schemaVersion: z.number().optional() })
      .parse(rawLine).schemaVersion;
    if (version === 2) {
      return JSON.stringify(OwnerInstruction.parse(rawLine));
    }
    if (version !== 1) {
      throw new Error(`line ${n + 1}: schemaVersion ${version}`);
    }
    changed += 1;
    return JSON.stringify(convertedLineOf(LineV1Schema.parse(rawLine)));
  });
  return {
    changed,
    lines: out.length,
    text: out.map((l) => `${l}\n`).join("") + text.slice(end),
  };
};

/**
 * Converts the file under the memory lock: a backup first (`<state>/instructions-v1-backup/<stamp>.jsonl`), then the
 * whole file at once, then one commit in the data repo. `dryRun` reads and converts, writing nothing. Null,
 * the file untouched, while another run holds the lock or when a line of his was appended meanwhile (outside the lock,
 * `appendOwnerInstruction`): try again.
 */
export const convertInstructionsToV2 = async (
  o: {
    backupDir?: string;
    commit?: boolean;
    dryRun?: boolean;
    file?: string;
    now?: Date;
  } = {}
) => {
  const file = o.file ?? INSTRUCTIONS;
  const run = async () => {
    const before = await readFile(file, "utf-8").catch(() => null);
    if (before === null) {
      return { changed: 0, lines: 0, note: "no instructions file" };
    }
    const converted = convertedFileOf(before);
    if (o.dryRun === true || converted.changed === 0) {
      return {
        changed: converted.changed,
        dryRun: o.dryRun === true,
        lines: converted.lines,
      };
    }
    const dir = o.backupDir ?? join(LIFE_STATE_DIR, "instructions-v1-backup");
    await mkdir(dir, { recursive: true });
    const stamp = (o.now ?? clock()).toISOString().replaceAll(":", "-");
    const backup = join(dir, `${stamp}.jsonl`);
    await copyFile(file, backup);
    const wrote = withInstructionLock(() => {
      if (readFileSync(file, "utf-8") !== before) {
        return false;
      }
      writeWhole(file, converted.text);
      return true;
    });
    if (!wrote) {
      return null;
    }
    if (o.commit !== false) {
      await commitMemory(
        [relative(dirname(dirname(file)), file)],
        "Convert his instructions to v2 (his yes of 17 Dec 2026)",
        dirname(dirname(file))
      );
    }
    return { backup, changed: converted.changed, lines: converted.lines };
  };
  return await locked(run);
};

/**
 * The conversion at Life's start: whatever reads messages or acts by his instructions (the watcher, the night, the agent
 * service) awaits it first, since v1 lines read as none. Nothing left to convert: nothing, no lock. It waits for a run
 * holding the memory lock (another of the three converting, or a night); a failure throws, so its caller never starts
 * on instructions it can't read. A checkout never converts the app's own data.
 */
export const convertInstructionsAtStart = async (
  o: Parameters<typeof convertInstructionsToV2>[0] = {},
  pause: () => Promise<void> = () => Bun.sleep(TRY_AGAIN_MS)
): Promise<void> => {
  const file = o.file ?? INSTRUCTIONS;
  const text = await readFile(file, "utf-8").catch(() => "");
  if (convertedFileOf(text).changed === 0) {
    return;
  }
  if (isAppState(LIFE_STATE_DIR)) {
    throw new Error("his instructions are v1: only Life.app converts them");
  }
  if ((await convertInstructionsToV2(o)) === null) {
    await pause();
  }
  // Again until nothing is left: another run may have held the lock, or a line of his came meanwhile.
  await convertInstructionsAtStart(o, pause);
};
