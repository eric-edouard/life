import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_STATE_DIR } from "@life/server/src/core/paths";
import { gitOut } from "@life/server/src/core/proc";
import { checkout, factTable, linkState } from "./bench";

const counts = (held: number) => ({
  both: 1,
  contradicted: 1,
  held,
  missed: 0,
  outdated: 0,
  restated: 1,
  trues: 21,
  ungraded: 0,
});
const row = (label: string, model: string, held?: number) => ({
  label,
  llm: model,
  model,
  ...(held === undefined
    ? { error: "exited 1" }
    : {
        calls: 46,
        cost: "subscription",
        failed: 0,
        held: counts(held),
        memoryLines: 700,
        minutes: 40,
        stated: counts(90),
        timeline: {
          duplicates: 1,
          end: { checked: 8, ok: 5 },
          extra: 3,
          found: 10,
          merged: 2,
          missed: 4,
          place: { checked: 9, ok: 8 },
          start: { checked: 10, ok: 7 },
          truth: 16,
        },
      }),
});
const about = { answered: 99, days: ["2026-10-20"], facts: 38 };

test("bench table: within the baseline's spread (or 3) is a tie; no baseline is said so", () => {
  const t = factTable(
    [
      row("life1", "life", 14),
      row("life2", "life", 16),
      row("opus1", "opus", 17),
      row("mimo1", "mimo", 9),
    ],
    about
  );
  expect(t).toContain("| life1 | life | 14/21 | 2 | 1 | baseline |");
  expect(t).toContain("| opus1 | opus | 17/21 | 2 | 1 | tie |");
  expect(t).toContain("| mimo1 | mimo | 9/21 | 2 | 1 | -6.0 |");
  expect(t).toContain("90/21, 2 wrong, 1 kept both");
  expect(t).toContain("wrong (of 38)");
  expect(t).toContain(
    "10/16, 2 merged, 3 extra, 1 dup, start 7/10, end 5/8, place 8/9"
  );
  const alone = factTable(
    [row("life1", "life"), row("opus1", "opus", 17)],
    about
  );
  expect(alone).toContain("no baseline");
  expect(alone).toContain("| life1 | life | failed: exited 1 |");
});

test("a bench worktree runs its own code: its workspace packages resolve inside it, never to the main checkout", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "life-checkout-"));
  const dir = join(tmp, "code");
  const repo = join(tmp, "repo");
  try {
    await mkdir(join(repo, "apps/server"), { recursive: true });
    await Bun.write(
      join(repo, "package.json"),
      JSON.stringify({
        dependencies: { "@life/server": "workspace:*" },
        name: "bench-fixture",
        workspaces: ["apps/*"],
      })
    );
    await Bun.write(
      join(repo, "apps/server/package.json"),
      JSON.stringify({ name: "@life/server", version: "1.0.0" })
    );
    await Bun.write(
      join(repo, "bunfig.toml"),
      '[install]\nlinker = "hoisted"\n'
    );
    // A workspace-only lockfile can be made without downloading anything.
    await Bun.$`bun install --lockfile-only`.cwd(repo).quiet();
    gitOut(repo, ["init", "-q"]);
    gitOut(repo, ["add", "package.json", "apps", "bunfig.toml", "bun.lock"]);
    gitOut(repo, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "Fixture",
    ]);
    await checkout(dir, [], repo);
    expect(realpathSync(join(dir, "node_modules/@life/server"))).toBe(
      join(realpathSync(dir), "apps/server")
    );
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
});

test("a linked state dir is the live state's by links: removing it leaves the live files and folders whole", async () => {
  await mkdir(join(LIFE_STATE_DIR, "kept"), { recursive: true });
  await writeFile(join(LIFE_STATE_DIR, "kept", "a.txt"), "live");
  await writeFile(join(LIFE_STATE_DIR, "kept.json"), "{}");
  const to = join(await mkdtemp(join(tmpdir(), "life-link-")), "state");
  await linkState(to, ["kept", "kept.json"]);
  expect((await readdir(to)).sort()).toEqual(["kept", "kept.json"]);
  await rm(to, { force: true, recursive: true });
  expect(await readdir(join(LIFE_STATE_DIR, "kept"))).toEqual(["a.txt"]);
  expect(await Bun.file(join(LIFE_STATE_DIR, "kept.json")).exists()).toBe(true);
});
