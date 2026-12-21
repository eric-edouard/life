import { untracedOf } from "./merge-trace";
import type { Io } from "./promotion-io";
import type { PromotionState, RepairCause } from "./promotion-state";
import { SHORT_SHA, save } from "./promotion-state";
import { nextVersionOf, promotionTitleOf } from "./promotion-version";

/** The trailer a picked fix carries: the main commit it was picked from (publication.py and outgoing.ts read it). */
const PICK_TRAILER = "Picked-from-main";

/** Keeps the batch's picked candidate reachable in the promoter's checkout until the batch ends. */
const PICKED_REF = "refs/life-promotion/picked";

/** Drops the picked candidate's local ref: its batch ended or fell back to main. Absent is fine. */
const dropPickedRef = (io: Io): void => {
  io.gitOk(["update-ref", "-d", PICKED_REF]);
};

interface Tips {
  main: string;
  production: string;
}

const fixesOf = (causes: RepairCause[]): string[] =>
  causes.flatMap((cause: RepairCause): string[] =>
    cause.status === "fixed" ? (cause.landed ?? []) : []
  );

const firstParentLineOf = (io: Io, from: string, to: string): string[] =>
  io
    .git(["rev-list", "--first-parent", "--reverse", `${from}..${to}`])
    .split("\n")
    .filter(Boolean);

/** The earliest first-parent main snapshot after `pin` holding every fix; a side branch counts at its merge. */
const firstFixedSnapshot = (
  io: Io,
  causes: RepairCause[],
  pin: string | undefined,
  main: string
): string | undefined => {
  if (pin === undefined) {
    return undefined;
  }
  const fixes = fixesOf(causes);
  const hasAllFixes = (head: string): boolean =>
    fixes.every((fix: string): boolean =>
      io.gitOk(["merge-base", "--is-ancestor", fix, head])
    );
  if (hasAllFixes(pin)) {
    return undefined;
  }
  return firstParentLineOf(io, pin, main).find(hasAllFixes);
};

const HELD_CASE =
  /\.json: .*; main already names it there since ([0-9a-f]{40}): this checkout lacks that commit$/u;

/**
 * The main commits a failed local check names, when the cases gate is its only failure and every problem it prints is
 * a case main already holds (`heldOnMainOf`, scripts/gates/cases-check.ts). Anything else names none.
 */
const heldCaseFixesOf = (log: string): string[] => {
  const lines = log
    .split("\n")
    .map((line: string): string => line.trimEnd())
    .filter(Boolean);
  const failed = lines.findIndex((line: string): boolean =>
    line.startsWith("✗ ")
  );
  if (lines[failed]?.startsWith("✗ cases (") !== true) {
    return [];
  }
  const named = lines
    .slice(failed + 1)
    .map((line: string): string => HELD_CASE.exec(line)?.[1] ?? "");
  return named.length > 0 && named.every(Boolean) ? [...new Set(named)] : [];
};

/**
 * A batch whose only failure is cases main already holds takes those commits as its fixes and rechecks, without a
 * coordinator: the pinned snapshot plus its fixes, as after a repair round. The log is the candidate's own output, so a
 * named commit counts only on main. Each commit is taken once: a case still failing after its pick, or nothing to
 * recheck, is undefined and a coordinator looks.
 */
const heldCasesRecheckOf = (
  io: Io,
  state: PromotionState,
  named: string[],
  evidence: string
): PromotionState | undefined => {
  const main = io.git(["rev-parse", "refs/remotes/origin/main"]);
  const earlier = state.repair?.causes ?? [];
  // A coordinator may have reported a fix by a short sha: a prefix match errs towards the coordinator.
  const isTaken = (sha: string): boolean =>
    fixesOf(earlier).some((fix: string): boolean =>
      sha.startsWith(fix.toLowerCase())
    );
  if (
    named.length === 0 ||
    named.some(
      (sha: string): boolean =>
        isTaken(sha) || !io.gitOk(["merge-base", "--is-ancestor", sha, main])
    )
  ) {
    return undefined;
  }
  const causes = [
    ...earlier,
    ...named.map((sha: string): RepairCause => ({
      attempts: 0,
      failed: 0,
      id: `case-held-on-main-${sha.slice(0, SHORT_SHA)}`,
      landed: [sha],
      status: "fixed",
    })),
  ];
  const pinned = state.pinned ?? state.candidate;
  const recheck = firstFixedSnapshot(io, causes, pinned, main);
  if (recheck === undefined) {
    return undefined;
  }
  return {
    ...state,
    infra: 0,
    note: "cases main already holds picked; combined recheck due",
    phase: "idle",
    pinned,
    recheck,
    repair: {
      ...(state.repair ?? {
        batch: state.candidate ?? "",
        evidence,
        launchedAt: 0,
        launches: 0,
        rounds: 0,
      }),
      causes,
    },
  };
};

/** A hotfix may arrive even after the repair was pinned. Keep that pin as a lower
 * bound and take the first fold containing production, leaving later landings out. */
const recheckWithProduction = (
  io: Io,
  pin: string | undefined,
  tips: Tips
): string | undefined => {
  if (pin === undefined) {
    return tips.main;
  }
  if (!io.gitOk(["merge-base", "--is-ancestor", pin, tips.main])) {
    return undefined;
  }
  const hasProduction = (sha: string): boolean =>
    io.gitOk(["merge-base", "--is-ancestor", tips.production, sha]);
  return hasProduction(pin)
    ? pin
    : firstParentLineOf(io, pin, tips.main).find(hasProduction);
};

/** One fix picked onto `onto` by plumbing; a fix whose parent is `onto` is taken as is. Throws on a conflict. */
const pickOnto = (io: Io, onto: string, fix: string): string => {
  const parent = io.git(["rev-parse", `${fix}^`]);
  if (parent === onto) {
    return fix;
  }
  const tree =
    io
      .git(["merge-tree", "--write-tree", "--merge-base", parent, onto, fix])
      .split("\n")[0] ?? "";
  const message = io.git(["log", "-1", "--format=%B", fix]);
  return io.git([
    "commit-tree",
    tree,
    "-p",
    onto,
    "-m",
    `${message}\n\n${PICK_TRAILER}: ${fix}`,
  ]);
};

/**
 * The repaired batch's own candidate: its pin plus only its fixes, picked in main's first-parent order (a fix already in
 * the pin is skipped). Undefined, for today's path, when a fix is a merge, off main's first-parent line or conflicts.
 */
const pickedCandidateOf = (
  io: Io,
  pin: string,
  causes: RepairCause[],
  main: string
): string | undefined => {
  try {
    const fixes = new Set(
      fixesOf(causes)
        .map((fix: string): string =>
          io.git(["rev-parse", "--verify", `${fix}^{commit}`])
        )
        .filter(
          (fix: string): boolean =>
            !io.gitOk(["merge-base", "--is-ancestor", fix, pin])
        )
    );
    const ordered = firstParentLineOf(io, pin, main).filter((sha: string) =>
      fixes.has(sha)
    );
    const isPickable = ordered.every(
      (fix: string): boolean =>
        io.git(["rev-list", "--parents", "-n", "1", fix]).split(" ").length ===
        2
    );
    if (ordered.length !== fixes.size || !isPickable) {
      return undefined;
    }
    let candidate = pin;
    for (const fix of ordered) {
      candidate = pickOnto(io, candidate, fix);
    }
    return candidate;
  } catch {
    return undefined;
  }
};

/**
 * What a due batch pins. A repaired batch whose production stayed put takes its pin plus its own picked fixes, so main's
 * newer landings stay out; otherwise (a failed pick, an emergency fix) the first main snapshot holding all its fixes,
 * then the first fold holding production. `main` is undefined when the recheck left main.
 */
const promotionRecheckOf = (
  io: Io,
  state: PromotionState,
  tips: Tips
): { main?: string; pinned?: string } => {
  const { pinned, repair } = state;
  if (
    state.recheck !== undefined &&
    pinned !== undefined &&
    repair !== undefined
  ) {
    const picked =
      tips.production === state.base
        ? pickedCandidateOf(io, pinned, repair.causes, tips.main)
        : undefined;
    if (picked !== undefined) {
      // The picked candidate exists only in this checkout until pushed: a local ref keeps gc from pruning it.
      io.git(["update-ref", PICKED_REF, picked]);
      return { main: picked, pinned };
    }
    dropPickedRef(io);
    const snapshot =
      firstFixedSnapshot(io, repair.causes, pinned, tips.main) ?? pinned;
    return { main: recheckWithProduction(io, snapshot, tips) };
  }
  return { main: recheckWithProduction(io, state.recheck, tips) };
};

/** A picked candidate's push runs the pre-push hook's privacy scan: bounded, then infrastructure. */
const PUSH_TIMEOUT_MINUTES = 5;
const MINUTE = 60_000;
const PUSH_TIMEOUT_MS: number = PUSH_TIMEOUT_MINUTES * MINUTE;

/** Pushes a picked candidate, which exists only in the promoter's checkout, to its branch. "" when pushed, else why not. */
const pushCandidate = (io: Io, candidate: string, branch: string): string => {
  try {
    io.git(
      ["push", "--quiet", "origin", `${candidate}:refs/heads/${branch}`],
      undefined,
      PUSH_TIMEOUT_MS
    );
    return "";
  } catch (error) {
    return `could not push the picked candidate: ${String(error)}`;
  }
};

const rangeCommits = (
  io: Io,
  base: string,
  head: string
): { body: string; parents: number; sha: string; subject: string }[] =>
  io
    .git(["log", "--format=%H%x1f%P%x1f%s%x1f%b%x1e", `${base}..${head}`])
    .split("\x1e")
    .map((r: string): string => r.trim())
    .filter(Boolean)
    .map((r: string) => {
      const [sha = "", parents = "", subject = "", body = ""] = r.split("\x1f");
      return {
        body,
        parents: parents.split(" ").filter(Boolean).length,
        sha,
        subject,
      };
    });

/** Pins main as the candidate, listing (never blocking on) commits no door traced. */
const pinCandidate = async (
  io: Io,
  state: PromotionState,
  tips: { main: string; production: string }
): Promise<PromotionState> => {
  const commits = rangeCommits(io, tips.production, tips.main);
  const pushed = io.pushed();
  const untraced = untracedOf(commits, (sha: string): boolean =>
    pushed.has(sha)
  );
  // Listed, never blocking (as merge-trace.ts): a GitHub merge-button merge can't be repaired, and the full
  // verification and the verifier approval below cover the whole range either way.
  if (untraced.length > 0) {
    await io.log(
      `untraced on main: ${untraced.map((c: { sha: string }): string => c.sha.slice(0, SHORT_SHA)).join(", ")}`
    );
  }
  const version = nextVersionOf(io);
  return save(io, {
    ...state,
    approval: undefined,
    recheck: undefined,
    base: tips.production,
    branch: `promote/v${version}`,
    candidate: tips.main,
    title: promotionTitleOf(version, commits.length),
    version,
    lastStart: io.now(),
    phase: "approval",
    localRetried: undefined,
    rerun: false,
    run: undefined,
  });
};

export {
  dropPickedRef,
  firstFixedSnapshot,
  heldCaseFixesOf,
  heldCasesRecheckOf,
  PICK_TRAILER,
  PICKED_REF,
  pinCandidate,
  promotionRecheckOf,
  pushCandidate,
};
