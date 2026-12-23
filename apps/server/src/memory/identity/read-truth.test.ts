import { describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { git } from "../../core/git";
import { LOG_DIR } from "../../core/log";
import {
  FIXTURES,
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  real,
} from "../../core/paths";
import { SETTINGS } from "../../core/settings";
import { Chat } from "../../records/chats";
import { Organization } from "../../records/organizations";
import {
  goalProjects,
  goalsOf,
  parseOwnerText,
} from "../../records/owner-text";
import { Person } from "../../records/people-file";
import { WATCH } from "../../voice-server/voice-store";
import { commitMemory } from "../store/commit-memory";
import { OUT } from "../store/memory-paths";
import type { Truth } from "./read-truth";
import {
  integrity,
  loadTruth,
  projectHeaderOf,
  projectPeopleAndChatsOf,
  readAgentScopeNames,
  readDirectoryChangesSince,
} from "./read-truth";

const person = (id: string, whatsapp: string[] = []): Person => ({
  aliases: [],
  handles: { email: [], phone: [], whatsapp },
  id,
  name: id,
  projects: [],
});

const chat = (over: Partial<Chat>): Chat => ({
  id: "!a:matrix.local",
  name: "A",
  ...over,
});

const truth = (over: Partial<Truth>): Truth => ({
  areas: [],
  chats: [chat({})],
  me: parseOwnerText("# Me\n\nJean.\n\n## Goals\n1. Be well."),
  organizations: [],
  people: [person("me"), person("dad")],
  projects: [],
  ...over,
});

describe("integrity", () => {
  test("a consistent map has no issues", () => {
    expect(integrity(truth({}))).toEqual([]);
  });

  test("one phone number on two people is refused", () => {
    const issues = integrity(
      truth({
        people: [
          person("me"),
          person("dad", ["+33600000000"]),
          person("hans", ["+33600000000"]),
        ],
      })
    );
    expect(issues).toContain("+33600000000 belongs to both dad and hans");
  });

  test("a chat listed twice is refused", () => {
    expect(integrity(truth({ chats: [chat({}), chat({})] }))).toContain(
      "chat !a:matrix.local is listed twice"
    );
  });

  test("a chat's id is a room id or a WhatsApp id, and never another chat's whatsapp", () => {
    const ok = (id: string) => Chat.safeParse({ id, name: "A" }).success;
    expect(
      ["!a:matrix.local", "1204@g.us", "10000000001@s.whatsapp.net"].map(ok)
    ).toEqual([true, true, true]);
    expect(["shop group", "iMessage;+;chat1"].map(ok)).toEqual([false, false]);
    expect(
      integrity(
        truth({
          chats: [chat({ whatsapp: "1204@g.us" }), chat({ id: "1204@g.us" })],
        })
      )
    ).toContain("chat !a:matrix.local's whatsapp is another chat's id");
  });

  test("an area listed twice is refused", () => {
    const issues = integrity(
      truth({
        areas: [
          { id: "shop", name: "Shop" },
          { id: "shop", name: "Shop again" },
        ],
      })
    );
    expect(issues).toContain("area shop is listed twice");
  });

  type P = Truth["projects"][number];
  const project = (id: string, over: Partial<P> = {}): P => ({
    area: "work",
    chats: [],
    deadlines: [],
    id,
    name: id,
    notes: "",
    people: [],
    repos: [],
    schemaVersion: 1,
    status: "active",
    ...over,
  });

  test("a project's line names its repos, and says nothing of them when it has none", () => {
    expect(projectHeaderOf(project("shop"))).toBe(
      "Project shop (shop, active)"
    );
    expect(
      projectHeaderOf(project("shop", { repos: ["shop-site", "shop-app"] }))
    ).toBe("Project shop (shop, active); repos: shop-site, shop-app");
  });

  test("a project in an area that is not listed, or with a chat that is not, is refused", () => {
    const issues = integrity(
      truth({
        projects: [project("lifelog", { chats: ["!ghost:matrix.local"] })],
      })
    );
    expect(issues).toContain("project lifelog names unknown area work");
    expect(issues).toContain(
      "project lifelog names unknown chat !ghost:matrix.local"
    );
  });

  test("me.md's goals are optional, and name projects that exist", () => {
    expect(integrity(truth({ me: parseOwnerText("# Me\n\nJean.") }))).toEqual(
      []
    );
    const me = parseOwnerText(
      "# Me\n\nJean.\n\n## Goals\n1. Be free. (`ghost`)"
    );
    expect(integrity(truth({ me }))).toEqual([
      "a goal in me.md names unknown project ghost",
    ]);
  });

  test("people and organizations share one id space and their handles; an organization names people and projects that exist; a project may name it", () => {
    const org = (id: string, over: object = {}) =>
      Organization.parse({ id, name: id, ...over });
    const issues = integrity(
      truth({
        organizations: [
          org("dad"),
          org("shop", {
            handles: { whatsapp: ["+33600000000"] },
            people: [
              { id: "dad", role: "owner", until: 2024 },
              { id: "ghost", role: "clerk" },
            ],
            projects: ["nowhere"],
          }),
        ],
        people: [person("me"), person("dad", ["+33600000000"])],
      })
    );
    expect(issues).toEqual([
      "person dad is listed twice",
      "+33600000000 belongs to both dad and shop",
      "organization shop names unknown person ghost",
      "organization shop names unknown project nowhere",
    ]);
    expect(
      integrity(
        truth({
          areas: [{ id: "work", name: "Work" }],
          organizations: [org("shop")],
          projects: [project("bakery", { people: ["shop"] })],
        })
      )
    ).toEqual([]);
    // `until` is a year or a day; a domain is a host name.
    expect(
      [2024, "2024-05-01", "May"].map(
        (until) =>
          Organization.safeParse({
            id: "shop",
            name: "Shop",
            people: [{ id: "dad", role: "owner", until }],
          }).success
      )
    ).toEqual([true, true, false]);
    expect(
      Organization.safeParse({ domains: ["@shop"], id: "shop", name: "Shop" })
        .success
    ).toBe(false);
  });

  test("a repo in two projects is refused", () => {
    const repos = ["bakery-hq"];
    const issues = integrity(
      truth({
        areas: [{ id: "work", name: "Work" }],
        projects: [project("bakery", { repos }), project("lifelog", { repos })],
      })
    );
    expect(issues).toContain(
      "repo bakery-hq belongs to both bakery and lifelog"
    );
  });
});

test("truth/me.md gives who he is (its first paragraph) and his goals", () => {
  const me = parseOwnerText(
    "# Me\n\nA citizen of two countries.\n\n## Goals\n1. Be free."
  );
  expect(me.about).toBe("A citizen of two countries.");
  expect(me.goals).toBe("1. Be free.");
});

test("tests read made-up data, and it is a consistent map", async () => {
  // This run's own copy of apps/server/src/test-data, outside any repo: a test can never commit.
  expect(OWNER_DATA_DIR.startsWith(real(tmpdir()))).toBe(true);
  expect(readdirSync(join(OWNER_DATA_DIR, "truth")).sort()).toEqual(
    readdirSync(join(FIXTURES, "truth")).sort()
  );
  expect(integrity(await loadTruth())).toEqual([]);
  expect((await loadTruth()).organizations.map((o) => o.id)).toEqual([
    "test-bakery",
  ]);
  // A directory with no organizations.yaml has none.
  rmSync(join(OWNER_DATA_DIR, "truth", "organizations.yaml"));
  try {
    expect((await loadTruth()).organizations).toEqual([]);
  } finally {
    cpSync(
      join(FIXTURES, "truth", "organizations.yaml"),
      join(OWNER_DATA_DIR, "truth", "organizations.yaml")
    );
  }
  await expect(commitMemory(["memory"], "t")).rejects.toThrow(
    "not a repo of its own"
  );
  // His data is never pushed: a data repo with a remote is refused before anything is staged.
  git(OWNER_DATA_DIR, ["init", "-q"]);
  git(OWNER_DATA_DIR, [
    "remote",
    "add",
    "origin",
    "https://example.test/x.git",
  ]);
  try {
    await expect(commitMemory(["memory"], "t")).rejects.toThrow("never pushed");
    git(OWNER_DATA_DIR, ["remote", "remove", "origin"]);
    git(OWNER_DATA_DIR, ["config", "user.name", "Test"]);
    git(OWNER_DATA_DIR, ["config", "user.email", "test@example.test"]);
    expect(await commitMemory(["truth"], "Test commit")).toBe(true);
    expect(await commitMemory(["truth"], "Unchanged")).toBe(false);
    expect(
      git(OWNER_DATA_DIR, ["log", "-1", "--format=%s"]).stdout.toString().trim()
    ).toBe("Test commit");
  } finally {
    rmSync(join(OWNER_DATA_DIR, ".git"), { force: true, recursive: true });
  }
});

test("me.md's goals are the block under Goals; its first paragraph is who he is", () => {
  const me = parseOwnerText(
    "# Me\n\nJean, in Oslo.\nTwo lines.\n\n## Goals\n1. Be free.\n2. Be well.\n\n## Accounts\n- x\n"
  );
  expect(me.about).toBe("Jean, in Oslo. Two lines.");
  expect(me.goals).toBe("1. Be free.\n2. Be well.");
});

test("a birthday is --MM-DD or YYYY-MM-DD, and a real date", () => {
  const ok = (birthday: string) =>
    Person.safeParse({ birthday, id: "ana", name: "Ana" }).success;
  expect([ok("--02-29"), ok("1993-11-12")]).toEqual([true, true]);
  expect([ok("--02-30"), ok("11-12"), ok("1993-13-01")]).toEqual([
    false,
    false,
    false,
  ]);
});

test("a test run's state is all in its copy of the data, never the checkout's derived/", () => {
  for (const path of [LIFE_STATE_DIR, SETTINGS, LOG_DIR, OUT, WATCH]) {
    expect(path.startsWith(OWNER_DATA_DIR)).toBe(true);
    expect(path.startsWith(LIFE_CODE_DIR)).toBe(false);
  }
});

test("his data and Life's state are real paths: nothing copies or removes through a link", () => {
  expect(OWNER_DATA_DIR).toBe(real(OWNER_DATA_DIR));
  expect(LIFE_STATE_DIR).toBe(real(LIFE_STATE_DIR));
});

test("his goals' projects, in his order", () => {
  expect(
    goalProjects(
      "1. Be free (`lynx`, `life`).\n2. Earn from `shop`\n   and more."
    )
  ).toEqual([["lynx", "life"], ["shop"]]);
});

test("his goals in his words: a bracket of only project ids left out, an id inside a sentence kept as a word, on one line", () => {
  expect(
    goalsOf(
      "1. Be free (`lynx`, `life`).\n2. Earn from `shop`\n   and more.\n3. Rest."
    )
  ).toEqual([
    { projects: ["lynx", "life"], text: "Be free." },
    { projects: ["shop"], text: "Earn from shop and more." },
    { projects: [], text: "Rest." },
  ]);
  expect(goalsOf()).toEqual([]);
});

test("me.md's what Life may keep is the block under its heading; absent or empty, there is no limit", () => {
  const me = parseOwnerText(
    "# Me\n\nJean.\n\n## What Life may keep\nNothing about my health.\nNo drugs.\n\n## Goals\n1. Be free."
  );
  expect(me.mayKeep).toBe("Nothing about my health.\nNo drugs.");
  expect(me.goals).toBe("1. Be free.");
  expect(
    parseOwnerText("# Me\n\nJean.\n\n## Goals\n1. Be free.").mayKeep
  ).toBeUndefined();
  expect(
    parseOwnerText("# Me\n\n## What Life may keep\n\n").mayKeep
  ).toBeUndefined();
});

describe("projectPeopleAndChatsOf", () => {
  const project = (over: Partial<Truth["projects"][number]>) => ({
    area: "shop",
    chats: [],
    deadlines: [],
    id: "shop",
    name: "Shop",
    notes: "",
    people: [],
    repos: [],
    schemaVersion: 1 as const,
    status: "active" as const,
    ...over,
  });

  test("people from both directions in order, handles per platform, chats by their key", () => {
    const ana = { ...person("ana", ["+10000000001"]), projects: ["shop"] };
    const t = truth({
      chats: [
        chat({ id: "!g:example.test", whatsapp: "1203@g.us" }),
        chat({ id: "!r:example.test" }),
        chat({ id: "1204@g.us" }),
      ],
      people: [person("me"), person("bob"), ana, person("cy")],
      projects: [
        project({
          chats: [
            "!r:example.test",
            "!none:example.test",
            "!g:example.test",
            "1204@g.us",
          ],
          people: ["cy", "bob", "ghost"],
        }),
      ],
    });
    const held = projectPeopleAndChatsOf(t, "shop");
    expect(held?.people.map((p) => p.id)).toEqual(["cy", "bob", "ana"]);
    expect(held?.people[2]?.handles).toEqual([
      { platform: "whatsapp", values: ["+10000000001"] },
    ]);
    expect(held?.chats).toEqual([
      { isSure: false, key: "!r:example.test", name: "A" },
      { isSure: true, key: "1203@g.us", name: "A" },
      { isSure: true, key: "1204@g.us", name: "A" },
    ]);
    expect(projectPeopleAndChatsOf(t, "other")).toBeNull();
  });
});

test("what of his directory changed since a night: each person, organization and link added or edited after the last commit before it, never one left as it was", () => {
  const data = mkdtempSync(join(tmpdir(), "directory-changes-"));
  mkdirSync(join(data, "truth"));
  const write = (people: string, organizations: string) => {
    writeFileSync(join(data, "truth", "people.yaml"), people);
    writeFileSync(join(data, "truth", "organizations.yaml"), organizations);
  };
  const env = {
    GIT_AUTHOR_DATE: "2026-11-19T10:00:00Z",
    GIT_COMMITTER_DATE: "2026-11-19T10:00:00Z",
  };
  try {
    write(
      "people:\n  - id: ann\n    name: Ann\n  - id: bob\n    name: Bob\n",
      "organizations:\n  - id: acme\n    name: Acme\n    people:\n      - id: ann\n        role: Founder\n      - id: bob\n        role: Engineer\n"
    );
    // Not a repo: a failure, never "everything changed".
    expect(() =>
      readDirectoryChangesSince("2026-11-20T00:00:00Z", data)
    ).toThrow();
    for (const args of [
      ["init", "-q"],
      ["add", "."],
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-qm",
        "a",
      ],
    ]) {
      Bun.spawnSync(["git", "-C", data, ...args], {
        env: { ...process.env, ...env },
      });
    }
    // No commit before the night: everything is new.
    expect(readDirectoryChangesSince("2026-11-18T00:00:00Z", data)).toEqual(
      new Set(["ann", "bob", "acme", "acme|ann", "acme|bob"])
    );
    // Bob's role edited and Cid added after the night: Ann and her link are left as they were.
    write(
      "people:\n  - id: ann\n    name: Ann\n  - id: bob\n    name: Bob\n  - id: cid\n    name: Cid\n",
      "organizations:\n  - id: acme\n    name: Acme\n    people:\n      - id: ann\n        role: Founder\n      - id: bob\n        role: CTO\n"
    );
    expect(readDirectoryChangesSince("2026-11-20T00:00:00Z", data)).toEqual(
      new Set(["cid", "acme", "acme|bob"])
    );
  } finally {
    rmSync(data, { force: true, recursive: true });
  }
});

test("agent scope names: areas as he orders them, then projects by name; a finished one only when it holds a choice", () => {
  const data = mkdtempSync(join(tmpdir(), "scope-names-"));
  const project = (id: string, name: string, status: string) => {
    writeFileSync(
      join(data, "truth", "projects", `${id}.md`),
      `---\nid: ${id}\nname: ${name}\narea: home\nschemaVersion: 1\nstatus: ${status}\n---\n`
    );
  };
  try {
    expect(readAgentScopeNames([], data)).toEqual([]);
    mkdirSync(join(data, "truth", "projects"), { recursive: true });
    writeFileSync(
      join(data, "truth", "areas.yaml"),
      "schemaVersion: 1\nareas:\n  - id: work\n    name: Work\n  - id: home\n    name: Home\n"
    );
    project("roof", "Roof", "active");
    project("garden", "Garden", "parked");
    project("move", "Move", "done");
    project("boat", "Boat", "dropped");
    expect(readAgentScopeNames(["project:move"], data)).toEqual([
      { id: "area:work", name: "Work" },
      { id: "area:home", name: "Home" },
      { area: "area:home", id: "project:garden", name: "Garden" },
      { area: "area:home", id: "project:move", name: "Move" },
      { area: "area:home", id: "project:roof", name: "Roof" },
    ]);
    // Regression case `agent-scope-names-unreadable`: a file he is halfway through editing never stops Settings.
    writeFileSync(join(data, "truth", "areas.yaml"), "areas: [\n  - id: {");
    expect(readAgentScopeNames([], data)).toBeUndefined();
  } finally {
    rmSync(data, { force: true, recursive: true });
  }
});
