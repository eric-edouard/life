import { expect, test } from "bun:test";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { testWorkspace } from "../shared/test-workspace";
import { readExternalPilot, syncPilotFeed } from "./pilot-feed";

const now = Date.parse("2026-01-03T00:00:00Z");
const first = { build: "20260101.1234", expires: "2026-03-01T10:00:00Z" };
// Apple reports a build made before 10:00 UTC without its leading zero ("20260102.934").
const newer = { ...first, build: "20260102.0934" };

const list = (data: unknown[]) => Promise.resolve(JSON.stringify({ data }));

function apple(active: string[], partial = false) {
  return (args: string[]) => {
    const cmd = args.slice(0, 3).join(" ");
    if (args[0] === "apps") {
      return list([{ id: "app" }]);
    }
    if (cmd === "testflight groups list") {
      if (!args.includes("--external")) {
        throw new Error("missing --external");
      }
      return list([{ id: "external" }]);
    }
    if (cmd === "testflight groups links") {
      if (!args.includes("--paginate")) {
        throw new Error("missing --paginate");
      }
      return Promise.resolve(
        JSON.stringify({
          data: ["older", "new", "expired"].map((id) => ({ id })),
          links: partial ? { next: "next" } : {},
        })
      );
    }
    if (args[1] === "list") {
      if (!args.includes("--paginate")) {
        throw new Error("missing --paginate");
      }
      return list(
        ["older", "new", "internal", "expired"].map((id, index) => ({
          id,
          attributes: {
            version: [
              "20260101.1234",
              "20260102.934",
              "20260102.1545",
              "20260102.1600",
            ][index],
            expirationDate:
              id === "expired"
                ? "2026-01-03T00:00:00Z"
                : "2026-03-01T12:00:00+02:00",
            processingState: "VALID",
          },
        }))
      );
    }
    if (cmd !== "builds build-beta-detail view") {
      throw new Error(`unexpected asc command: ${cmd}`);
    }
    const buildId = args[4];
    if (buildId === undefined || !["older", "new"].includes(buildId)) {
      throw new Error(`unexpected build id: ${buildId ?? "missing"}`);
    }
    return Promise.resolve(
      JSON.stringify({
        data: {
          attributes: {
            externalBuildState: active.includes(buildId)
              ? "IN_BETA_TESTING"
              : "READY_FOR_BETA_SUBMISSION",
          },
        },
      })
    );
  };
}

test("only external testing counts, including withdrawal and expiry", async () => {
  expect(await readExternalPilot("app", apple(["older", "new"]), now)).toEqual(
    newer
  );
  expect(await readExternalPilot("app", apple(["older"]), now)).toEqual(first);
  expect(await readExternalPilot("app", apple([]), now)).toEqual({});
  await expect(
    readExternalPilot("app", apple([], true), now)
  ).rejects.toThrow();
  await expect(
    readExternalPilot("app", () => Promise.resolve('{"data":[]}'), now)
  ).rejects.toThrow();
});

test("one-file remote advances on confirmed changes alone and refuses a racing publisher", async () => {
  using tmp = testWorkspace();
  const cwd = tmp.path;
  const remote = join(cwd, "remote.git");
  const git = (...args: string[]) => execOk(["git", ...args], { cwd });
  await git("init", "-q", "-b", "main");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await git("init", "--bare", "-q", remote);
  await git("remote", "add", "origin", remote);
  const sync = (value: object) =>
    syncPilotFeed(cwd, () => Promise.resolve(value), true);
  const read = () =>
    git("--git-dir", remote, "show", "pilot-ios:pilot-ios.json");
  const start = await sync(first);
  expect(JSON.parse(await read())).toEqual(first);
  expect(await sync(first)).toBe("unchanged");
  let turn = 0;
  await expect(
    syncPilotFeed(cwd, () => Promise.resolve(++turn === 1 ? newer : {}), true)
  ).rejects.toThrow("changed");
  await expect(
    syncPilotFeed(cwd, () => Promise.reject(new Error("offline")), true)
  ).rejects.toThrow("offline");
  const headAfterRace = (
    await git("--git-dir", remote, "rev-parse", "pilot-ios")
  ).trim();
  expect(headAfterRace).toBe(start);
  turn = 0;
  await expect(
    syncPilotFeed(
      cwd,
      async () => {
        turn += 1;
        if (turn === 2) {
          await sync(newer);
        }
        return {};
      },
      true
    )
  ).rejects.toThrow();
  expect(JSON.parse(await read())).toEqual(newer);
  await sync({});
  expect(JSON.parse(await read())).toEqual({});
  const refs = (
    await git("--git-dir", remote, "for-each-ref", "--format=%(refname)")
  ).trim();
  expect(refs).toBe("refs/heads/pilot-ios");
  const treeFiles = (
    await git("--git-dir", remote, "ls-tree", "--name-only", "pilot-ios")
  ).trim();
  expect(treeFiles).toBe("pilot-ios.json");
}, 15_000);
