import { describe, expect, test as it } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { execOk } from "@life/server/src/core/proc";

import { FIXTURE_NOW, release } from "./release-main-fixture";

const TITLE = "Main Linux watch";
const AN_HOUR_S = 3600;
const EXECUTABLE = 0o755;
const DISPATCH = `gh workflow run portable.yml --ref main -f group=linux -f title=${TITLE}`;

interface Run {
  conclusion?: string;
  displayTitle?: string;
  headSha: string;
}

/** GitHub's runs of portable.yml on main, newest first; `undefined` conclusion is still running. */
const listRuns = async (state: string, runs: Run[]): Promise<void> => {
  await writeFile(
    join(state, "gh-runs"),
    JSON.stringify(
      runs.map((run, i) => ({
        conclusion: run.conclusion ?? "",
        displayTitle: run.displayTitle ?? TITLE,
        headSha: run.headSha,
        status: run.conclusion === undefined ? "in_progress" : "completed",
        url: `https://runs.invalid/${i}`,
      }))
    )
  );
};

/** The tests lane's first tick, on `runs` made from the fixture's two commits. */
const tick = (
  runs: (at: { first: string; head: string }) => Run[],
  options: Partial<Parameters<typeof release>[0]> = {}
) =>
  release({
    diverged: false,
    hasRepairAgent: true,
    lane: "tests",
    ...options,
    before: async (at) => {
      // Answers the list from a file, so a later tick can see newer runs.
      const gh = join(at.state, "..", "stubs", "gh");
      await writeFile(
        gh,
        `#!/bin/sh\necho "gh $*" >>'${join(at.state, "..", "calls")}'\ncase "$*" in "run list"*) cat '${join(at.state, "gh-runs")}' ;; esac\n`
      );
      await chmod(gh, EXECUTABLE);
      await listRuns(at.state, runs(at));
      await options.before?.(at);
    },
  });

const countOf = (calls: string, part: string): number =>
  calls.split(part).length - 1;

describe("release-tests-lane", () => {
  it.concurrent("main-tests-watch-runs: an untested tip gets one Linux run under the watch's own title", async () => {
    // regression case: main-tests-watch-runs
    const [untested, running, tested, unrelated, cancelled] = await Promise.all(
      [
        tick(({ first }) => [{ conclusion: "success", headSha: first }]),
        tick(({ first }) => [{ headSha: first }]),
        tick(({ head }) => [{ conclusion: "success", headSha: head }]),
        tick(({ head }) => [
          { conclusion: "success", displayTitle: "Life CI", headSha: head },
        ]),
        tick(({ head }) => [{ conclusion: "cancelled", headSha: head }]),
      ]
    );
    expect(countOf(untested.calls, DISPATCH)).toBe(1);
    expect(running.calls).not.toContain("gh workflow run");
    expect(tested.calls).not.toContain("gh workflow run");
    expect(countOf(unrelated.calls, DISPATCH)).toBe(1);
    expect(countOf(cancelled.calls, DISPATCH)).toBe(1);
    for (const result of [untested, running, tested, unrelated, cancelled]) {
      expect(result.code).toBe(0);
      expect(result.calls).not.toContain("repair-agent");
      expect(result.deployed).toBe(false);
    }
  });

  it.concurrent("main-tests-watch-repairs-once: a red run starts one coordinator, and only a green one ends it", async () => {
    // regression case: main-tests-watch-repairs-once
    const at = { first: "", head: "" };
    const result = await tick(
      (shas) => {
        Object.assign(at, shas);
        return [{ conclusion: "failure", headSha: shas.first }];
      },
      {
        before: async ({ state }) => {
          const origin = join(state, "..", "origin.git");
          await execOk(["git", "-C", origin, "tag", "v1.6.1", "main~1"]);
          await execOk(["git", "-C", origin, "tag", "v1.10.0", "main"]);
          await execOk(["git", "-C", origin, "tag", "v2-draft", "main~1"]);
        },
      }
    );
    expect(result.calls).toContain(
      "repair-agent Repair main's Linux tests (v1.10.0 → next) | coordinate"
    );
    expect(result.calls).toContain(
      "Your job ends when one is green\non a commit holding your fixes"
    );
    expect(result.read("tests.repair")).toBe(`${FIXTURE_NOW} thread-1`);
    // The next commit is tested while the first failure is being repaired.
    expect(countOf(result.calls, DISPATCH)).toBe(1);

    // A different red, then a cancelled run: still the one coordinator.
    const { state } = result;
    await listRuns(state, [
      { conclusion: "cancelled", headSha: at.head },
      { conclusion: "timed_out", headSha: at.head },
    ]);
    await result.run("tick", "tests");
    expect(countOf(result.callsNow(), "repair-agent ")).toBe(1);
    expect(result.read("tests.status")).toContain("repaired by thread-1");

    await listRuns(state, [{ conclusion: "success", headSha: at.head }]);
    await result.run("tick", "tests");
    expect(result.read("tests.repair")).toBe("");
    expect(result.read("tests.status")).toStartWith("green at ");

    // The next breakage starts at once.
    await listRuns(state, [{ conclusion: "failure", headSha: at.head }]);
    await result.run("tick", "tests");
    expect(countOf(result.callsNow(), "repair-agent ")).toBe(2);
    expect(result.callsNow()).toContain(`Last green commit: ${at.head}`);
  });

  it.concurrent("main-tests-watch-repairs-once: a started coordinator is remembered even when the log can't be written", async () => {
    const result = await tick(
      ({ first }) => [{ conclusion: "failure", headSha: first }],
      { before: ({ state }) => mkdir(join(state, "release.log")) }
    );
    expect(result.calls).toContain("repair-agent ");
    expect(result.read("tests.repair")).toBe(`${FIXTURE_NOW} thread-1`);
  });

  it.concurrent("main-tests-watch-second-coordinator: after 2 hours of red the next one is told of the first, even past a failed launch", async () => {
    // regression case: main-tests-watch-second-coordinator
    const since = `${FIXTURE_NOW - 2 * AN_HOUR_S} thread-0`;
    const red = ({ first }: { first: string }) => [
      { conclusion: "failure", headSha: first },
    ];
    const old = ({ state }: { state: string }) =>
      writeFile(join(state, "tests.repair"), `${since}\n`);
    const [next, early, unlaunched] = await Promise.all([
      tick(red, { before: old }),
      tick(red, {
        before: ({ state }) =>
          writeFile(
            join(state, "tests.repair"),
            `${FIXTURE_NOW - AN_HOUR_S} thread-0\n`
          ),
      }),
      tick(red, {
        before: async (at) => {
          await old(at);
          await writeFile(
            join(at.state, "..", "repair-agent"),
            "#!/bin/sh\nexit 4\n"
          );
        },
      }),
    ]);
    expect(next.calls).toContain("Thread thread-0 was started on this");
    expect(next.read("tests.repair")).toBe(`${FIXTURE_NOW} thread-1`);
    expect(early.calls).not.toContain("repair-agent");
    expect(unlaunched.read("tests.repair")).toBe(since);
    expect(unlaunched.read("tests.repair-tried")).toBe(String(FIXTURE_NOW));
    expect(unlaunched.read("release.log")).toContain(
      "no repair coordinator could start"
    );
    // Tried again only after 10 minutes.
    const launcher = join(unlaunched.state, "..", "repair-agent");
    await writeFile(
      launcher,
      `#!/bin/sh\n{ echo "repair-agent $1"; cat; } >>'${join(unlaunched.state, "..", "calls")}'\necho thread-2\n`
    );
    await unlaunched.run("tick", "tests");
    expect(unlaunched.callsNow()).not.toContain("repair-agent");
    await writeFile(join(unlaunched.state, "tests.repair-tried"), "1\n");
    await unlaunched.run("tick", "tests");
    expect(unlaunched.callsNow()).toContain("Thread thread-0 was started");
    expect(unlaunched.read("tests.repair")).toBe(`${FIXTURE_NOW} thread-2`);
  });

  it.concurrent("main-tests-watch-own-lane: it runs held and beside a Mac release, never on a parked Mac, and a silent GitHub changes nothing", async () => {
    // regression case: main-tests-watch-own-lane
    const none = () => [];
    const [held, busy, parked, silent] = await Promise.all([
      tick(none, { held: "the owner's hold" }),
      tick(none, {
        before: async ({ state }) => {
          await mkdir(join(state, "lock"));
          await writeFile(join(state, "lock", "pid"), `${process.pid}\n`);
        },
      }),
      tick(none, { macParked: true }),
      tick(none, {
        before: ({ state }) =>
          writeFile(
            join(state, "..", "stubs", "gh"),
            `#!/bin/sh\necho "gh $*" >>'${join(state, "..", "calls")}'\nexit 1\n`
          ),
      }),
    ]);
    expect(countOf(held.calls, DISPATCH)).toBe(1);
    expect(countOf(busy.calls, DISPATCH)).toBe(1);
    expect(parked.calls).not.toContain("gh ");
    expect(silent.calls).toContain("gh run list");
    expect(silent.calls).not.toContain("gh workflow run");
    expect(silent.code).toBe(0);
    // Its lock is free again, and another lane's is untouched.
    expect(busy.read("tests.lock/pid")).toBe("");
    expect(busy.read("lock/pid")).toBe(String(process.pid));
  });
});
