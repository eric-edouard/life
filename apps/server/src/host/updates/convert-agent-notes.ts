import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { stageBeside, whileBusy, writeJson } from "../../core/files";
import { DATA_GIT_FLAGS, dataGitEnvOf } from "../../core/git";
import { sha256Hex } from "../../core/hash";
import { releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { pathInside } from "../../core/path-inside";
import { real } from "../../core/paths";
import { exec } from "../../core/proc";

// Owner approval, 2 Jan 2027. No working file or index is checked out, reset or added.
const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const hasRepo = (dir: string) =>
  entry(dir)?.isDirectory() === true &&
  entry(join(dir, ".git"))?.isDirectory() === true;

async function git(dir: string, ...args: string[]) {
  const result = await exec(
    [
      "git",
      "-C",
      dir,
      ...DATA_GIT_FLAGS,
      "-c",
      "core.fsmonitor=false",
      "--no-replace-objects",
      ...args,
    ],
    {
      env: {
        ...dataGitEnvOf(),
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
      },
      group: true,
    }
  );
  if (result.code !== 0 || result.timedOut)
    throw new Error("Cannot read or verify agent history");
  return result.stdout;
}

async function isStandalone(dir: string) {
  if (await git(dir, "remote")) {
    log("agent-service.runtime", { what: "notes-migration.remote" });
    return false;
  }
  return (
    ![
      "worktrees",
      "modules",
      "commondir",
      "shallow",
      "objects/info/alternates",
      "index.lock",
    ].some((name) => entry(join(dir, ".git", name))) &&
    real((await git(dir, "rev-parse", "--show-toplevel")).trimEnd()) ===
      real(dir)
  );
}

// T3's turn checkpoints are not notes: the bundle keeps them, the pages and their count leave them out.
const NOTE_COMMITS = ["--exclude=refs/t3/*", "--all"];

type Page = { automatic: number; lines: string[]; missing: Set<string> };

async function readPages(dir: string) {
  // Three NULs cannot occur in a subject or file name. Git separates paths with single NULs.
  const history = await git(
    dir,
    "log",
    ...NOTE_COMMITS,
    "--root",
    "--diff-merges=first-parent",
    "--no-renames",
    "--no-show-signature",
    "--name-only",
    "-z",
    "--format=%x00%x00%x00%H %cs %s"
  );
  const pages = new Map<string, Page>();
  const seen = new Set<string>();
  for (const record of history.split(/\0{3,}/u).slice(1)) {
    const [header = "", ...names] = record.split("\0");
    const [id, date, ...words] = header.split(" ");
    const subject = words.join(" ");
    if (id === undefined || id === "" || seen.has(id))
      throw new Error("Duplicate history line");
    seen.add(id);
    const paths = names
      .map((name, i) => (i === 0 ? name.replace(/^\n/u, "") : name))
      .filter(Boolean);
    const folders = new Set(
      paths.map((name) => name.slice(0, Math.max(0, name.indexOf("/"))))
    );
    // A cross-folder change belongs once in the root log, as does a commit with no paths.
    const folder = folders.size === 1 ? ([...folders][0] ?? "") : "";
    if (/[/\\:]/u.test(folder) || /^\.{1,2}$|^\.git$/iu.test(folder))
      throw new Error("Invalid notes folder");
    const page: Page = pages.get(folder) ?? {
      automatic: 0,
      lines: [],
      missing: new Set(),
    };
    pages.set(folder, page);
    if (/^(?:agent service|desk): .+ turn on .+$/u.test(subject))
      page.automatic++;
    else page.lines.push(`- ${date}  ${subject} (${id.slice(0, 12)})`);
    for (const name of paths) {
      if (!existsSync(join(dir, name))) page.missing.add(JSON.stringify(name));
    }
  }
  const ids = (await git(dir, "rev-list", ...NOTE_COMMITS)).trim().split("\n");
  if (ids.length !== seen.size || ids.some((id) => !seen.has(id)))
    throw new Error("Incomplete notes history");
  return pages;
}

function directory(path: string) {
  if (!entry(path)) mkdirSync(path, { mode: 0o700 });
  if (entry(path)?.isDirectory() !== true)
    throw new Error("Unsafe migration directory");
  return path;
}

function publish(
  dir: string,
  scratch: string,
  month: string,
  pages: Map<string, Page>,
  checkpoint: Migration["checkpoint"]
) {
  const outputs = new Map<string, string>();
  for (const [folder, page] of pages) {
    const home = directory(join(dir, folder));
    if (folder && entry(join(home, ".git")))
      throw new Error("Nested repository");
    const path = join(
      directory(join(home, "log")),
      `history-before-${month}.md`
    );
    const text = [
      "# Notes history",
      "",
      `Automatic turns: ${page.automatic}`,
      "",
      ...page.lines,
      ...(page.missing.size
        ? [
            "",
            "## Files no longer here",
            "",
            ...[...page.missing].map((name) => `- ${name}`),
          ]
        : []),
      "",
    ].join("\n");
    // Install complete pages without replacing even a dangling link or a concurrent edit.
    if (!entry(path)) {
      const temp = join(scratch, `page-${outputs.size}`);
      writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
      linkSync(temp, path);
      unlinkSync(temp);
      checkpoint?.("page");
    }
    outputs.set(path, text);
  }
  checkpoint?.("published");
  for (const [path, text] of outputs) {
    if (entry(path)?.isFile() !== true || readFileSync(path, "utf8") !== text)
      throw new Error("Notes history differs");
  }
}

type Migration = {
  dataDir: string;
  stateDir: string;
  lock: string;
  notes?: string;
  now: () => number;
  checkpoint?: (step: string, file?: string) => void;
};

export const notesReceipt = (state: string) =>
  join(state, "agent-notes-migrated.json");

/** Under startup admission and the service lock. Staged exports never authorize writes to an external path. */
export async function convertAgentNotes(o: Migration) {
  const { stateDir, notes, checkpoint } = o;
  if (existsSync(notesReceipt(stateDir))) return;
  const owner = takeOwned(o.lock, stateDir);
  if (owner === null) throw new Error("Agent service busy");
  try {
    const at = new Date(o.now()).toISOString();
    const backups = () => directory(join(stateDir, "migrations-backup"));
    if (
      notes !== undefined &&
      notes !== "" &&
      hasRepo(notes) &&
      pathInside(real(notes), real(o.dataDir)) === null &&
      pathInside(real(o.dataDir), real(notes)) === null &&
      pathInside(real(notes), real(stateDir)) === null &&
      (await isStandalone(notes)) &&
      (await git(notes, "rev-list", "--all", "--max-count=1"))
    ) {
      const refs = await git(notes, "show-ref", "--head");
      const backup = directory(
        join(backups(), `agent-notes-${sha256Hex(refs)}`)
      );
      if (entry(join(backup, "notes.git")))
        throw new Error("History already backed up");
      const bundle = join(backup, "notes.bundle");
      // A retry after a page conflict must not accumulate full copies of the repository.
      await using scratch = await stageBeside(bundle);
      const pending = join(scratch.path, "pending.bundle");
      await git(notes, "bundle", "create", pending, "--all");
      checkpoint?.("bundle", pending);
      await git(notes, "bundle", "verify", pending);
      // Verify reads the header and prerequisites. Unpack into an empty store to check the pack bytes too.
      const format = (
        await git(notes, "rev-parse", "--show-object-format")
      ).trim();
      await git(
        scratch.path,
        "init",
        "--bare",
        "-q",
        `--object-format=${format}`
      );
      const unpacked = await git(scratch.path, "bundle", "unbundle", pending);
      const sortedRefs = (text: string) =>
        text.trim().split("\n").toSorted().join("\n");
      if (sortedRefs(unpacked) !== sortedRefs(refs))
        throw new Error("Incomplete bundle");
      whileBusy(() => renameSync(pending, bundle));
      checkpoint?.("verified");
      const pages = await readPages(notes);
      const stamp = join(backups(), "agent-notes-month");
      if (!existsSync(stamp)) writeJson(stamp, at.slice(0, 7));
      const month: unknown = JSON.parse(readFileSync(stamp, "utf8"));
      if (typeof month !== "string" || !/^\d{4}-\d{2}$/u.test(month))
        throw new Error("Invalid migration month");
      publish(notes, scratch.path, month, pages, checkpoint);
      checkpoint?.("pages");
      if (
        refs !== (await git(notes, "show-ref", "--head")) ||
        !(await isStandalone(notes))
      )
        throw new Error("Repository changed");
      whileBusy(() =>
        renameSync(join(notes, ".git"), join(backup, "notes.git"))
      );
      checkpoint?.("moved");
    }
    const projects = join(stateDir, "projects");
    if (entry(projects)?.isDirectory() === true) {
      for (const name of readdirSync(projects)) {
        const dir = join(projects, name);
        if (!hasRepo(dir) || !(await isStandalone(dir))) continue;
        // Even unreachable commits and staged blobs are work. Only an empty object store qualifies.
        if (
          (await git(dir, "rev-list", "--all", "--max-count=1")) ||
          (await git(dir, "ls-files", "--stage", "-z")) ||
          (await git(
            dir,
            "cat-file",
            "--batch-all-objects",
            "--batch-check=%(objecttype)"
          ))
        )
          continue;
        const backup = mkdtempSync(join(backups(), "empty-project-"));
        whileBusy(() =>
          renameSync(join(dir, ".git"), join(backup, "project.git"))
        );
        checkpoint?.("project");
      }
    }
    writeJson(notesReceipt(stateDir), { at });
  } finally {
    releasePath(o.lock, owner);
  }
}
