import { expect, test } from "bun:test";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";

import { testWorkspace } from "../shared/test-workspace";
import { readExternalPilot, syncPilotFeed } from "./pilot-feed";

const now = Date.parse("2026-01-03T00:00:00Z");
const first = { build: "20260101.1234", expires: "2026-03-01T10:00:00Z" };
const newer = { ...first, build: "20260102.1334" };

function apple(active: string[], partial = false) {
  return (args: string[]) => {
    const cmd = args.slice(0, 3).join(" ");
    const list = (data: unknown[]) => Promise.resolve(JSON.stringify({ data }));
    if (args[0] === "apps") return list([{ id: "app" }]);
    if (cmd === "testflight groups list") {
      expect(args).toContain("--external");
      return list([{ id: "external" }]);
    }
    if (cmd === "testflight groups links") {
      expect(args).toContain("--paginate");
      return Promise.resolve(
        JSON.stringify({
          data: ["older", "new", "expired"].map((id) => ({ id })),
          links: partial ? { next: "next" } : {},
        })
      );
    }
    if (args[1] === "list") {
      expect(args).toContain("--paginate");
      return list(
        ["older", "new", "internal", "expired"].map((id, index) => ({
          id,
          attributes: {
            version: [
              "20260101.1234",
              "20260102.1334",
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
    expect(cmd).toBe("builds build-beta-detail view");
    expect(["older", "new"]).toContain(args[4]);
    return Promise.resolve(
      JSON.stringify({
        data: {
          attributes: {
            externalBuildState: active.includes(args[4] ?? "")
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
    readExternalPilot("app", async () => '{"data":[]}', now)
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
  const sync = (value: object) => syncPilotFeed(cwd, async () => value, true);
  const read = () =>
    git("--git-dir", remote, "show", "pilot-ios:pilot-ios.json");
  const start = await sync(first);
  expect(JSON.parse(await read())).toEqual(first);
  expect(await sync(first)).toBe("unchanged");
  let turn = 0;
  await expect(
    syncPilotFeed(cwd, async () => (++turn === 1 ? newer : {}), true)
  ).rejects.toThrow("changed");
  await expect(
    syncPilotFeed(
      cwd,
      async () => {
        throw new Error("offline");
      },
      true
    )
  ).rejects.toThrow("offline");
  expect(
    (await git("--git-dir", remote, "rev-parse", "pilot-ios")).trim()
  ).toBe(start);
  turn = 0;
  await expect(
    syncPilotFeed(
      cwd,
      async () => {
        if (++turn === 2) await sync(newer);
        return {};
      },
      true
    )
  ).rejects.toThrow();
  expect(JSON.parse(await read())).toEqual(newer);
  await sync({});
  expect(JSON.parse(await read())).toEqual({});
  expect(
    (
      await git("--git-dir", remote, "for-each-ref", "--format=%(refname)")
    ).trim()
  ).toBe("refs/heads/pilot-ios");
  expect(
    (
      await git("--git-dir", remote, "ls-tree", "--name-only", "pilot-ios")
    ).trim()
  ).toBe("pilot-ios.json");
}, 15000);
