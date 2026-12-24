import {
  accessSync,
  constants,
  lstatSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { z } from "zod";

import { sha256Of } from "../../core/hash";

// What a card's one admin command may be, and what else it uses (the Vault plan's section 4): checked at the ask and
// again right before the run (`host/admin/`). The command is an argument list, never a shell line: Life draws it from
// the stored list, so what he reads is what runs.

/** The most a command holds as he reads it, so he can read it whole. */
const COMMAND_CHARS = 1000;
/** Characters that hide, reorder or pass for a space in what he reads. */
const UNREADABLE =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;
/** A right-to-left letter (the blocks Unicode keeps for those scripts): neighbouring ones can be drawn swapped. */
const RIGHT_TO_LEFT =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/** An argument drawn as it is; any other is single-quoted. */
const PLAIN = /^[\w@%+=:,./-]+$/u;
/** The most links a path is followed through. */
const MOST_LINKS = 40;

/** A file, folder or place an argument names that another program could change; a regular file there by its hash. */
export const AdminUse = z
  .object({ path: z.string().min(1), sha256: z.string().optional() })
  .strict();
export type AdminUse = z.infer<typeof AdminUse>;

/** The command as he reads it, quoted as a shell would need it. */
export const commandLineOf = (command: readonly string[]): string =>
  command
    .map((a) => (PLAIN.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`))
    .join(" ");

/** Whether an octal permission digit holds the write bit. */
const canWrite = (digit: number): boolean => digit % 4 >= 2;

/** Whether only root can change the file or folder at `stat`: owned by root, no group or other write. */
const isRootOnly = ({ mode, uid }: { mode: number; uid: number }): boolean =>
  uid === 0 && !canWrite(Math.floor(mode / 8) % 8) && !canWrite(mode % 8);

/** Why the program can't be run: not its own real path, not a runnable file, or one other programs could swap. */
const programProblemOf = (program: string): string | false => {
  if (!isAbsolute(program)) {
    return "the program is given by its full path, like `/usr/sbin/softwareupdate`";
  }
  try {
    if (realpathSync(program) !== program) {
      return `${program} is not the program's own real path: give the real one`;
    }
    if (!statSync(program).isFile()) {
      return `${program} is not a program`;
    }
    accessSync(program, constants.X_OK);
    for (let at = program; ; at = dirname(at)) {
      if (!isRootOnly(statSync(at))) {
        return `other programs could change ${at}: Life runs only programs that root alone can change, so not Homebrew's or /usr/local's own`;
      }
      if (at === dirname(at)) {
        return false;
      }
    }
  } catch {
    return `${program} can't be read, so it can't be run`;
  }
};

/** Why this command may not be asked or run, in words its asker can act on; false when it may. */
export const adminCommandProblemOf = (
  command: readonly string[]
): string | false => {
  if (command.some((a) => UNREADABLE.test(a))) {
    return "the command holds a control, invisible or direction-changing character: he must read exactly what runs";
  }
  if (command.some((a) => RIGHT_TO_LEFT.test(a))) {
    return "the command holds right-to-left letters (Hebrew, Arabic), which can be drawn in another order than they run: give left-to-right names only, renaming or copying a file first if need be";
  }
  if (commandLineOf(command).length > COMMAND_CHARS) {
    return `the command is longer than ${COMMAND_CHARS} characters: he must be able to read it whole`;
  }
  return programProblemOf(command[0] ?? "");
};

/** The stat of `path` itself (a link as a link), or undefined when nothing is there or it can't be looked at. */
const entryAt = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

/**
 * What `name` leads to from `/`, links followed, and whether something other than root can change it: it or any folder
 * on the way, the place where nothing is yet included.
 */
const reachOf = (name: string): { changeable: boolean; path: string } => {
  const left = name.split("/");
  let path = "/";
  let changeable = !isRootOnly(lstatSync(path));
  let links = 0;
  while (left.length > 0) {
    const part = left.shift() ?? "";
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      path = dirname(path);
      continue;
    }
    const next = join(path, part);
    const entry = entryAt(next);
    if (entry === undefined) {
      return { changeable, path: join(next, ...left) };
    }
    if (entry.isSymbolicLink() && links < MOST_LINKS) {
      links += 1;
      const to = readlinkSync(next);
      if (isAbsolute(to)) {
        path = "/";
      }
      left.unshift(...to.split("/"));
      continue;
    }
    changeable ||= !isRootOnly(entry);
    path = next;
  }
  return { changeable, path };
};

/** An argument, and what follows its first `=`. */
const namesOf = (argument: string): string[] => {
  const at = argument.indexOf("=");
  return at === -1 ? [argument] : [argument, argument.slice(at + 1)];
};

/**
 * What the command's arguments name that other programs could change, each once, a regular file there hashed. Throws,
 * in words, for one that can't be shown or read.
 */
export const readAdminUses = async (
  command: readonly string[]
): Promise<AdminUse[]> => {
  const paths = new Set(
    command
      .slice(1)
      .flatMap(namesOf)
      .map(reachOf)
      .filter((r) => r.changeable)
      .map((r) => r.path)
  );
  const uses: AdminUse[] = [];
  for (const path of paths) {
    if (UNREADABLE.test(path)) {
      throw new Error(
        "an argument leads to a path with a character he couldn't read"
      );
    }
    if (RIGHT_TO_LEFT.test(path)) {
      throw new Error(
        "an argument leads to a path with right-to-left letters (Hebrew, Arabic), which he can't be shown in the order it is: use a left-to-right name, renaming or copying the file first"
      );
    }
    if (entryAt(path)?.isFile() === true) {
      try {
        uses.push({ path, sha256: await sha256Of(path) });
      } catch {
        throw new Error(
          `${path} can't be read, so Life can't check it stays the same`
        );
      }
    } else {
      uses.push({ path });
    }
  }
  return uses;
};
