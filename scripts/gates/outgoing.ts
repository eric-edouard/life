import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

import { gitOut } from "@life/server/src/core/git";
import { z } from "zod";

import policy from "../../.work-on-code.json" with { type: "json" };
import {
  HUNK_DIFF_ARGS,
  parsePickHunks,
  parsePickPaths,
  REGULAR_FILE_MODES,
  spliceSelectedHunks,
} from "../shared/diff-hunks";
import { execSyncResult } from "../shared/script-cli";
import { mapPool } from "../shared/worker-pool";
import { readChangedPaths } from "./check-scope";
import { hasPublicationProof, readCleanTree } from "./check-trees";
import { scrub } from "./scrub-check";

const ZERO = "0000000000000000000000000000000000000000";
const MAIN = "refs/heads/main";
const PRODUCTION = "refs/heads/production";
const SHA = /^[a-f0-9]{40}$/u;
const direct = policy.directToMain.map(
  (pattern: string) => new Bun.Glob(pattern)
);
const protectedPaths = policy.strict
  .filter((pattern: string): boolean => !pattern.startsWith("!"))
  .map((pattern: string): Bun.Glob => new Bun.Glob(pattern));
const CODE = /\.(?:ts|swift|css)$/u;
const SENSITIVE =
  /\b(?:import\s+(?!SwiftUI\b|(?:\{[^}]*\}\s+from\s+)?["'](?:bun:test|\.\/[\w-]+)["'])|require\s*\(|fetch|Bun|process|globalThis|eval|Function|URLSession|FileManager|UserDefaults|Keychain|UIApplication|Task|send|writeFile|openURL)\b|https?:|@import|url\s*\(/u;
const directPath = (file: string): boolean =>
  direct.some((g: Bun.Glob) => g.match(file)) &&
  !protectedPaths.some((g: Bun.Glob): boolean => g.match(file));

type PublisherRecord = Record<string, unknown>;
const readRecord = (file: string): PublisherRecord =>
  z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(readFileSync(file, "utf8")));
const commonFile = (name: string): string =>
  join(
    gitOut(".", ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    name
  );

/** The publisher's record for this exact write. Each write to main or dev needs its own matching record. */
const requirePublisher = (
  ref: string,
  base: string,
  head: string
): PublisherRecord => {
  const usage =
    ref === MAIN
      ? "Use tools/merge-pr.sh or tools/push-main.sh"
      : "Production moves only by the promoter (tools/promote.sh) or an emergency PR";
  const name =
    ref === MAIN ? "life-publication.json" : "life-publication-production.json";
  if (
    Bun.env.LIFE_PUSH_ATTEMPT === undefined ||
    Bun.env.LIFE_PUSH_ATTEMPT === ""
  ) {
    throw new Error(usage);
  }
  const record = readRecord(commonFile(name));
  if (
    record.attempt !== Bun.env.LIFE_PUSH_ATTEMPT ||
    record.phase !== "publishing" ||
    record.target !== ref ||
    record.head !== head ||
    record.base !== base ||
    record.worktree !== process.cwd() ||
    (ref === PRODUCTION && record.kind !== "promotion")
  ) {
    throw new Error(usage);
  }
  return record;
};

/** A promotion admits its whole range on the promoter's verified evidence for exactly this candidate. */
const isVerifiedPromotion = (
  record: PublisherRecord,
  base: string,
  head: string
): boolean => {
  if (record.kind !== "promotion" || typeof record.evidence !== "string") {
    return false;
  }
  // Only the promoter's own record counts, as in publication.py.
  if (
    resolve(dirname(record.evidence)) !== resolve(commonFile("life-promotion"))
  ) {
    return false;
  }
  const evidence = readRecord(record.evidence);
  return (
    evidence.verdict === "green" &&
    evidence.candidate === head &&
    evidence.base === base &&
    evidence.run === record.run &&
    // The hosted run is read back from GitHub, never taken from the evidence file's word.
    execSyncResult(
      [
        "bun",
        "scripts/doors/promotion-run.ts",
        "verify",
        String(evidence.run),
        head,
        String(evidence.branch),
        commonFile("."),
      ],
      { cwd: join(import.meta.dir, "../..") }
    ).code === 0
  );
};

const PICK_SOURCE = "%(trailers:key=Picked-from-main,valueonly)";
const PICK_PATHS_SOURCE = "%(trailers:key=Picked-paths,separator=%x1f)";
const PICK_HUNKS_SOURCE = "%(trailers:key=Picked-hunks,separator=%x1f)";
const MAX_RAW_GIT_BYTES = 64 * 1024 * 1024;

const rawTrailerOf = (dir: string, format: string, commit: string): string => {
  const res = execSyncResult(
    ["git", "log", "-1", `--format=${format}`, commit],
    {
      cwd: dir,
    }
  );
  if (res.code !== 0) {
    return "\u001F";
  }
  return res.stdout.endsWith("\n") ? res.stdout.slice(0, -1) : res.stdout;
};

const gitRawIn = (
  dir: string,
  args: string[],
  input?: Buffer
): { code: number; stdout: Buffer } => {
  const {
    GIT_DIFF_OPTS: _diffOpts,
    GIT_EXTERNAL_DIFF: _extDiff,
    ...env
  } = Bun.env;
  const res = spawnSync("git", args, {
    cwd: dir,
    env,
    input,
    maxBuffer: MAX_RAW_GIT_BYTES,
  });
  return {
    code: res.status ?? 1,
    stdout: res.stdout,
  };
};

const treeEntryOf = (
  dir: string,
  commit: string,
  path: string
): { mode: string; oid: string; type: string } | undefined => {
  const res = execSyncResult(
    [
      "git",
      "--literal-pathspecs",
      "ls-tree",
      "-z",
      `${commit}^{tree}`,
      "--",
      path,
    ],
    { cwd: dir }
  );
  if (res.code !== 0) {
    return undefined;
  }
  const entries = res.stdout.split("\0").filter(Boolean);
  if (entries.length !== 1) {
    return undefined;
  }
  const [meta = "", entryPath = ""] = (entries[0] ?? "").split("\t");
  if (entryPath !== path) {
    return undefined;
  }
  const [mode = "", type = "", oid = ""] = meta.split(" ");
  return mode !== "" && type !== "" && oid !== ""
    ? { mode, oid, type }
    : undefined;
};

const scopedTreeOf = (
  dir: string,
  sourceParent: string,
  source: string,
  paths: string[],
  hunks: [string, number[]][] = []
): string | undefined => {
  const indexFile = join(
    tmpdir(),
    `life-pick-${process.pid}-${randomUUID()}.idx`
  );
  const env = { ...Bun.env, GIT_INDEX_FILE: indexFile };
  try {
    if (
      execSyncResult(["git", "read-tree", `${sourceParent}^{tree}`], {
        cwd: dir,
        env,
      }).code !== 0
    ) {
      return undefined;
    }
    for (const path of paths) {
      const inFix = treeEntryOf(dir, source, path);
      const inParent = treeEntryOf(dir, sourceParent, path);
      if (inFix === undefined && inParent === undefined) {
        return undefined;
      }
      if (
        (inFix !== undefined && inFix.type !== "blob") ||
        (inParent !== undefined && inParent.type !== "blob")
      ) {
        return undefined;
      }
      const cmd =
        inFix !== undefined
          ? [
              "git",
              "update-index",
              "--add",
              "--cacheinfo",
              `${inFix.mode},${inFix.oid},${path}`,
            ]
          : ["git", "update-index", "--force-remove", "--", path];
      if (execSyncResult(cmd, { cwd: dir, env }).code !== 0) {
        return undefined;
      }
    }
    for (const [path, selected] of hunks) {
      const inFix = treeEntryOf(dir, source, path);
      const inParent = treeEntryOf(dir, sourceParent, path);
      if (
        inFix === undefined ||
        inParent === undefined ||
        inFix.type !== "blob" ||
        inParent.type !== "blob" ||
        inFix.mode !== inParent.mode ||
        !REGULAR_FILE_MODES.has(inParent.mode)
      ) {
        return undefined;
      }
      const parentBlob = gitRawIn(dir, ["cat-file", "blob", inParent.oid]);
      const fixBlob = gitRawIn(dir, ["cat-file", "blob", inFix.oid]);
      const diff = gitRawIn(dir, [
        ...HUNK_DIFF_ARGS,
        sourceParent,
        source,
        "--",
        path,
      ]);
      if (parentBlob.code !== 0 || fixBlob.code !== 0 || diff.code !== 0) {
        return undefined;
      }
      const spliced = spliceSelectedHunks(
        parentBlob.stdout,
        fixBlob.stdout,
        diff.stdout,
        selected
      );
      if (spliced === undefined) {
        return undefined;
      }
      const hashed = gitRawIn(dir, ["hash-object", "-w", "--stdin"], spliced);
      if (hashed.code !== 0) {
        return undefined;
      }
      const blobOid = hashed.stdout.toString("utf8").trim();
      if (
        execSyncResult(
          [
            "git",
            "update-index",
            "--add",
            "--cacheinfo",
            `${inParent.mode},${blobOid},${path}`,
          ],
          { cwd: dir, env }
        ).code !== 0
      ) {
        return undefined;
      }
    }
    const written = execSyncResult(["git", "write-tree"], { cwd: dir, env });
    return written.code === 0 ? written.stdout.trim() : undefined;
  } finally {
    rmSync(indexFile, { force: true });
  }
};

const parentsOf = (dir: string, commit: string): string[] =>
  gitOut(dir, ["rev-list", "--parents", "-n", "1", commit])
    .trim()
    .split(" ")
    .slice(1);
const isAncestor = (dir: string, ancestor: string, head: string): boolean =>
  execSyncResult(["git", "merge-base", "--is-ancestor", ancestor, head], {
    cwd: dir,
  }).code === 0;

/**
 * A verified pick: one parent, a Picked-from-main source that is a one-parent main commit, and exactly that source's
 * change (or its declared Picked-paths / Picked-hunks subset) rebuilt onto the pick's parent. A trailer alone, or edited content, is no pick.
 */
const isVerifiedPick = (dir: string, main: string, commit: string): boolean => {
  const source = gitOut(dir, ["log", "-1", `--format=${PICK_SOURCE}`, commit]);
  const [parent, ...others] = parentsOf(dir, commit);
  if (
    parent === undefined ||
    others.length > 0 ||
    !SHA.test(source) ||
    !isAncestor(dir, source, main)
  ) {
    return false;
  }
  const [sourceParent, ...sourceOthers] = parentsOf(dir, source);
  if (sourceParent === undefined || sourceOthers.length > 0) {
    return false;
  }
  const paths = parsePickPaths(rawTrailerOf(dir, PICK_PATHS_SOURCE, commit));
  if (paths === false) {
    return false;
  }
  const hunks = parsePickHunks(rawTrailerOf(dir, PICK_HUNKS_SOURCE, commit));
  if (hunks === false) {
    return false;
  }
  if (paths !== undefined && hunks !== undefined) {
    const pathSet = new Set(paths);
    if (hunks.some(([p]): boolean => pathSet.has(p))) {
      return false;
    }
  }
  const pickSource =
    paths === undefined && hunks === undefined
      ? source
      : scopedTreeOf(dir, sourceParent, source, paths ?? [], hunks ?? []);
  if (pickSource === undefined) {
    return false;
  }
  const rebuilt = execSyncResult(
    [
      "git",
      "merge-tree",
      "--write-tree",
      "--merge-base",
      sourceParent,
      parent,
      pickSource,
    ],
    { cwd: dir }
  );
  return (
    rebuilt.code === 0 &&
    rebuilt.stdout.split("\n")[0]?.trim() ===
      gitOut(dir, ["rev-parse", `${commit}^{tree}`])
  );
};

/** Every production commit main lacks is a verified pick of a main commit. */
const isPickedOnly = (
  dir: string,
  main: string,
  production: string
): boolean => {
  const commits = gitOut(dir, ["rev-list", production, `^${main}`])
    .split("\n")
    .filter(Boolean);
  return (
    commits.length > 0 &&
    commits.every((commit: string): boolean =>
      isVerifiedPick(dir, main, commit)
    )
  );
};

/**
 * A fold is a two-parent merge of the recorded production into the old main: Git's own merged tree, or main's tree as is
 * when production holds only picks of main's own commits (a repaired batch).
 */
const assertProductionFold = (
  record: PublisherRecord,
  base: string,
  head: string,
  dir = "."
): void => {
  const production = String(record.production);
  const tree = gitOut(dir, ["rev-parse", `${head}^{tree}`]).trim();
  const isPickFold = (): boolean =>
    isPickedOnly(dir, base, production) &&
    tree === gitOut(dir, ["rev-parse", `${base}^{tree}`]).trim();
  const isMerge = (): boolean =>
    tree ===
    gitOut(dir, ["merge-tree", "--write-tree", base, production])
      .split("\n")[0]
      ?.trim();
  if (
    parentsOf(dir, head).join(" ") !== `${base} ${production}` ||
    !(isPickFold() || isMerge())
  ) {
    throw new Error("A fold must merge production into main unchanged");
  }
};

const inspect = async (commit: string, isOwner: boolean): Promise<void> => {
  const entries = gitOut(".", [
    "diff-tree",
    "--root",
    "--no-commit-id",
    "--no-renames",
    "-r",
    "-m",
    "--raw",
    "-z",
    commit,
  ]).split("\0");
  const paths = new Set<string>();
  for (let i = 0; i < entries.length - 1; i += 2) {
    const file = entries[i + 1] ?? "";
    const [oldMode, mode] = (entries[i] ?? "").slice(1).split(" ");
    if (
      isOwner &&
      !(
        directPath(file) &&
        [oldMode, mode].every(
          (value) => value === "100644" || value === "000000"
        )
      )
    ) {
      throw new Error(`Use a PR for ${file}`);
    }
    if (mode !== "000000") {
      paths.add(file);
    }
  }
  if (
    isOwner &&
    [...paths].some(
      (f) =>
        CODE.test(f) && SENSITIVE.test(gitOut(".", ["show", `${commit}:${f}`]))
    )
  ) {
    throw new Error("Possible protected effect. Use a PR.");
  }
  if (paths.size > 0) {
    await scrub(
      [...paths].map((file) => `:(literal)${file}`),
      commit
    );
  }
};

const assertProof = (base: string, head: string): void => {
  const tree = readCleanTree(".");
  const files = readChangedPaths(".", base, head);
  if (
    tree === null ||
    gitOut(".", ["rev-parse", "HEAD"]) !== head ||
    !hasPublicationProof(".", tree, base, files)
  ) {
    throw new Error("Missing current clean publication proof");
  }
};

/** Production's hook write: a one-time seed at main, or a verified promotion. Returns whether the range is admitted. */
const isProductionWriteAdmitted = (w: {
  base: string;
  from: string;
  head: string;
  mode: string;
  ref: string;
}): boolean => {
  if (!(w.ref === PRODUCTION && w.mode === "hook")) {
    return false;
  }
  if (w.from === ZERO) {
    // Seeding production happens once, at main as checked by today's door.
    if (w.head !== gitOut(".", ["rev-parse", "origin/main"]).trim()) {
      throw new Error("Seed production at main");
    }
  } else if (
    !isVerifiedPromotion(
      requirePublisher(w.ref, w.base, w.head),
      w.base,
      w.head
    )
  ) {
    throw new Error("Production needs the promoter's verified evidence");
  }
  gitOut(".", ["merge-base", "--is-ancestor", w.base, w.head]);
  return true;
};

/** Main's write: the publisher's record, ancestry and proof; a fold is admitted by its shape. */
const isMainWriteAdmitted = (
  mode: string,
  base: string,
  head: string
): boolean => {
  let isAdmittedRange = false;
  if (mode === "hook") {
    const record = requirePublisher(MAIN, base, head);
    if (record.kind === "sync") {
      assertProductionFold(record, base, head);
      isAdmittedRange = true;
    }
  }
  if (mode === "hook" || mode === "--direct") {
    gitOut(".", ["merge-base", "--is-ancestor", base, head]);
  }
  if ((mode === "--proof" || mode === "hook") && !isAdmittedRange) {
    assertProof(base, head);
  }
  return isAdmittedRange;
};

const checkRef = async (line: string, mode: string): Promise<void> => {
  const [, oid, ref, from] = line.split(" ");
  if (
    !(
      oid !== undefined &&
      oid !== "" &&
      ref !== undefined &&
      ref !== "" &&
      from !== undefined &&
      from !== "" &&
      SHA.test(oid) &&
      SHA.test(from)
    )
  ) {
    throw new Error("Invalid push");
  }
  const isMain = ref === MAIN;
  if (isMain && (from === ZERO || oid === ZERO)) {
    throw new Error("Cannot create or delete main");
  }
  if (ref === PRODUCTION && oid === ZERO) {
    throw new Error("Cannot delete production");
  }
  if (oid === ZERO) {
    return;
  }
  const head = gitOut(".", ["rev-parse", "--verify", `${oid}^{commit}`]);
  const base = gitOut(".", [
    "rev-parse",
    "--verify",
    from === ZERO ? "origin/main" : `${from}^{commit}`,
  ]);
  // A promotion's code range is admitted by its evidence and a fold by its shape, never by the direct-push path list.
  const isAdmittedRange = isMain
    ? isMainWriteAdmitted(mode, base, head)
    : isProductionWriteAdmitted({ base, from, head, mode, ref });
  if (mode === "--proof") {
    return;
  }
  const commits = gitOut(".", ["rev-list", head, `^${base}`])
    .split("\n")
    .filter(Boolean);
  // Privacy inspection covers every commit of every write.
  await mapPool(commits, 1, (commit) =>
    inspect(commit, isMain && mode !== "--pr" && !isAdmittedRange)
  );
};

if (import.meta.main) {
  const [mode = "hook", ...rest] = Bun.argv.slice(2);
  if (
    rest.length > 0 ||
    !["hook", "--direct", "--pr", "--proof"].includes(mode)
  ) {
    throw new Error("Unknown publication mode");
  }
  const lines = (await Bun.stdin.text()).trim().split("\n").filter(Boolean);
  await mapPool(lines, 1, (line) => checkRef(line, mode));
}

export { assertProductionFold, directPath };
