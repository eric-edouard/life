import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { OWNER_DATA_DIR } from "../../core/paths";
import { loadTruth, TRUTH } from "../../memory/identity/read-truth";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { readToldLife, TOLD_LIFE } from "../../memory/units/told-life";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  directoryLog,
  file,
  setupDirectoryRepo,
} from "../../test-data/directory-repo";
import { changeDirectoryEntry } from "./change-directory-entry";

setupDirectoryRepo();
const said = "Add it, please.";

test("an invalid change is refused and truth/ is left as it was", async (): Promise<void> => {
  const before = file("people.yaml");
  await expect(
    changeDirectoryEntry({
      action: "add",
      area: "nowhere",
      kind: "project",
      name: "Shop",
      said,
    })
  ).rejects.toThrow("unknown area nowhere");
  await expect(
    changeDirectoryEntry({
      action: "add",
      handles: { email: ["owner@example.com"] },
      kind: "person",
      name: "Dup",
      said,
    })
  ).rejects.toThrow("belongs to both");
  await expect(
    changeDirectoryEntry({
      action: "add",
      kind: "goal",
      said,
      text: "Be bold. (`ghost`)",
    })
  ).rejects.toThrow("unknown project ghost");
  expect(file("people.yaml")).toBe(before);
  expect(existsSync(join(TRUTH, "projects", "shop.md"))).toBe(false);
});

// Regression who-card-answered-in-words (7 Dec 2026): his answer to a guessed person's card, typed in Ask Life, met this
// refusal and was only told to Life, so the card was asked again. The refusal names the answer that closes the card.
test("an edit of Life's guess is refused with the way to answer it: add the person, then same-person from the guess", async (): Promise<void> => {
  await expect(
    changeDirectoryEntry({
      action: "edit",
      id: "inf_kit-0a0a0a",
      kind: "person",
      relation: "his niece",
      said,
    })
  ).rejects.toThrow(
    "inf_kit-0a0a0a is Life's guess, not in his directory: add the person, then `correct_memory` kind `same-person` from person:inf_kit-0a0a0a to it."
  );
  await expect(
    changeDirectoryEntry({
      action: "edit",
      id: "nobody",
      kind: "person",
      said,
    })
  ).rejects.toThrow("person nobody is not in his directory.");
  // An area is never a guess's answer.
  await expect(
    changeDirectoryEntry({ action: "edit", id: "inf_kit", kind: "area", said })
  ).rejects.toThrow("area inf_kit is not in his directory.");
});

test("valid changes are written one entry at a time, commented lines kept, and committed with his words", async (): Promise<void> => {
  writeFileSync(join(TRUTH, "people.yaml"), `${file("people.yaml")}# kept\n`);
  // The answer is plain words: the fixture holds them as a JSON string.
  expectWire(
    "change_directory_entry",
    JSON.stringify(
      await changeDirectoryEntry({
        action: "add",
        kind: "area",
        name: "Work",
        said,
      })
    )
  );
  await changeDirectoryEntry({
    action: "add",
    area: "work",
    kind: "project",
    name: "Shop",
    repos: ["shop"],
    said,
  });
  await changeDirectoryEntry({
    action: "add",
    kind: "person",
    name: "Léa Martin",
    relation: "sister",
    said,
  });
  await changeDirectoryEntry({
    action: "edit",
    handles: { email: ["lea@example.com"] },
    id: "lea-martin",
    kind: "person",
    said,
  });
  await changeDirectoryEntry({
    action: "add",
    kind: "goal",
    said,
    text: "Grow the shop. (`shop`)",
  });
  await changeDirectoryEntry({
    action: "edit",
    kind: "goal",
    number: 1,
    said,
    text: "Be very well.",
  });
  await changeDirectoryEntry({
    action: "edit",
    kind: "may_keep",
    said,
    text: "Nothing about my health.",
  });
  expect(file("areas.yaml")).toContain('{"id":"work","name":"Work"}');
  expect(file("projects/shop.md")).toContain('repos: ["shop"]');
  expect(file("people.yaml")).toContain("# kept");
  expect(file("people.yaml")).toContain("lea@example.com");
  expect(file("me.md")).toContain(
    "1. Be very well.\n2. Grow the shop. (`shop`)"
  );
  expect(file("me.md")).toContain(
    "## What Life may keep\nNothing about my health."
  );
  expect(directoryLog()).toContain(
    "Truth, by his words: edit person lea-martin"
  );
  expect(directoryLog()).toContain(said);
});

// A project's status by his tap (20 Nov 2026): Parked, then Undo back to what it was; only its status line changes.
test("a project's status edit rewrites its status line alone, and back again", async (): Promise<void> => {
  await changeDirectoryEntry({
    action: "add",
    area: "work",
    kind: "project",
    name: "Kiosk",
    said,
    status: "waiting",
  });
  writeFileSync(
    join(TRUTH, "projects/kiosk.md"),
    `${file("projects/kiosk.md")}\nNotes he wrote.\n`
  );
  const before = file("projects/kiosk.md");
  const status = (to: "parked" | "waiting"): Promise<string> =>
    changeDirectoryEntry({
      action: "edit",
      id: "kiosk",
      kind: "project",
      said: "I dropped this whole project",
      status: to,
    });
  expect(await status("parked")).toBe("Done: edit project kiosk.");
  expect(file("projects/kiosk.md")).toBe(
    before.replace("status: waiting", 'status: "parked"')
  );
  expect(
    (await loadTruth()).projects.find((p) => p.id === "kiosk")?.status
  ).toBe("parked");
  await status("waiting");
  expect(file("projects/kiosk.md")).toBe(
    before.replace("status: waiting", 'status: "waiting"')
  );
});

// A one-off project (28 Nov 2026): its goal is his ask, word for word, within `said`; it ends done or dropped.
test("a one-off project keeps his ask as its goal, refuses words he did not say, and ends dropped", async (): Promise<void> => {
  const ask = "Sort out my old travel photos into albums";
  await changeDirectoryEntry({
    action: "add",
    id: "trips",
    kind: "area",
    name: "Trips",
    said: "Add a Trips area",
  });
  await expect(
    changeDirectoryEntry({
      action: "add",
      area: "trips",
      goal: "Delete every photo",
      kind: "project",
      name: "Travel photos",
      said: ask,
    })
  ).rejects.toThrow("word for word");
  await changeDirectoryEntry({
    action: "add",
    area: "trips",
    goal: ask,
    kind: "project",
    name: "Travel photos",
    said: `Please: ${ask}.`,
  });
  await changeDirectoryEntry({
    action: "edit",
    id: "travel-photos",
    kind: "project",
    said: "Drop the photos project",
    status: "dropped",
  });
  const p = (await loadTruth()).projects.find((x) => x.id === "travel-photos");
  expect([p?.goal, p?.status]).toStrictEqual([ask, "dropped"]);
});

test("refused: a goal over two lines, a heading in the text, a name with no id", async (): Promise<void> => {
  const before = file("me.md");
  const text = (t: string, kind: "goal" | "may_keep"): Promise<string> =>
    changeDirectoryEntry({ action: "add", kind, said, text: t });
  await expect(text("One.\n2. Two.", "goal")).rejects.toThrow("one line");
  await expect(text("## Goals", "goal")).rejects.toThrow("start with `#`");
  await expect(text("Fine.\n## Goals\nx", "may_keep")).rejects.toThrow(
    "start with `#`"
  );
  await expect(
    changeDirectoryEntry({ action: "add", kind: "area", name: "健康", said })
  ).rejects.toThrow("give an `id`");
  expect(file("me.md")).toBe(before);
});

test("calls at once each land, `$&` in his words stays as written, and a busy git still answers done", async (): Promise<void> => {
  await Promise.all(
    ["alpha", "beta", "gamma"].map((name) =>
      changeDirectoryEntry({ action: "add", kind: "area", name, said })
    )
  );
  for (const id of ["alpha", "beta", "gamma"]) {
    expect(file("areas.yaml")).toContain(`"id":"${id}"`);
  }
  await changeDirectoryEntry({
    action: "add",
    kind: "may_keep",
    said,
    text: "Never keep $& or $1.",
  });
  expect(file("me.md")).toContain("Never keep $& or $1.");
  // The night holds git's index: the write stands, the answer is still done, never a failure.
  writeFileSync(join(OWNER_DATA_DIR, ".git", "index.lock"), "");
  try {
    expect(
      await changeDirectoryEntry({
        action: "add",
        kind: "area",
        name: "Delta",
        said,
      })
    ).toStartWith("Done");
  } finally {
    rmSync(join(OWNER_DATA_DIR, ".git", "index.lock"), { force: true });
  }
  expect(file("areas.yaml")).toContain('"id":"delta"');
});

test("goal-edit-keeps-projects: editing goal words preserves indented metadata and the following goal", async (): Promise<void> => {
  const before = file("me.md");
  try {
    writeFileSync(
      join(TRUTH, "me.md"),
      "# Me\n\n## Goals\n1. Grow the shop.\n   projects: `shop`\n2. Be well.\n"
    );
    await changeDirectoryEntry({
      action: "edit",
      kind: "goal",
      number: 1,
      said,
      text: "Improve the shop.",
    });
    expect(file("me.md")).toBe(
      "# Me\n\n## Goals\n1. Improve the shop.\n   projects: `shop`\n2. Be well.\n"
    );
  } finally {
    writeFileSync(join(TRUTH, "me.md"), before);
  }
});

// Turn 1523 (17 Dec 2026): an unwanted project could not be removed, and its words fed the night as told-life.
test("a project is removed only while nothing names it and no open matter is filed under it; no change becomes told-life", async (): Promise<void> => {
  rmSync(TOLD_LIFE, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
  await changeDirectoryEntry({
    action: "add",
    kind: "area",
    name: "Chores",
    said,
  });
  await changeDirectoryEntry({
    action: "add",
    area: "chores",
    kind: "project",
    name: "Tidy test cards",
    said,
  });
  expect(readToldLife(new Date(0))).toEqual([]);
  const remove = (id: string) =>
    changeDirectoryEntry({ action: "remove", id, kind: "project", said });
  await expect(remove("../people")).rejects.toThrow();
  writeFileSync(
    join(TRUTH, "projects/misnamed.md"),
    '---\nschemaVersion: 1\nid: other\nname: "X"\narea: "chores"\nstatus: active\npeople: []\nchats: []\nrepos: []\n---\n'
  );
  await expect(remove("misnamed")).rejects.toThrow(
    "does not declare id misnamed"
  );
  rmSync(join(TRUTH, "projects/misnamed.md"));
  const at = "2026-12-03T10:00:00Z";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "The test cards are tidied",
    kind: "opened",
    matterId: "matter_00000000ab01",
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:whatsapp|7" },
    projects: ["tidy-test-cards"],
  });
  await expect(remove("tidy-test-cards")).rejects.toThrow(
    "1 open matter is filed under project tidy-test-cards"
  );
  appendMatterEvent({
    at: "2026-12-03T11:00:00Z",
    by: "owner",
    ending: "dropped",
    kind: "closed",
    matterId: "matter_00000000ab01",
    refs: [{ at, ref: "msg:whatsapp|7" }],
  });
  expect(await remove("tidy-test-cards")).toBe(
    "Done: remove project tidy-test-cards."
  );
  expect(existsSync(join(TRUTH, "projects/tidy-test-cards.md"))).toBe(false);
  expect(directoryLog()).toContain("remove project tidy-test-cards");
  await expect(remove("tidy-test-cards")).rejects.toThrow("is not there");
  expect(readToldLife(new Date(0))).toEqual([]);
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
});

test("a project a goal names is not removed", async (): Promise<void> => {
  await changeDirectoryEntry({
    action: "add",
    kind: "area",
    name: "Garden",
    said,
  });
  await changeDirectoryEntry({
    action: "add",
    area: "garden",
    kind: "project",
    name: "Pond",
    said,
  });
  const before = file("me.md");
  await changeDirectoryEntry({
    action: "add",
    kind: "goal",
    said,
    text: "Dig the test pond `pond`",
  });
  await expect(
    changeDirectoryEntry({
      action: "remove",
      id: "pond",
      kind: "project",
      said,
    })
  ).rejects.toThrow("names unknown project pond");
  expect(existsSync(join(TRUTH, "projects/pond.md"))).toBe(true);
  writeFileSync(join(TRUTH, "me.md"), before);
});

test("project edit refuses traversal and non-slug ids without touching scratch or files outside truth/", async (): Promise<void> => {
  const outside = join(OWNER_DATA_DIR, "escape.md");
  const original =
    '---\nschemaVersion: 1\nid: escape\nname: "Escape"\narea: "work"\nstatus: active\npeople: []\nchats: []\nrepos: []\n---\n';
  writeFileSync(outside, original);
  const meBefore = file("me.md");
  const logBefore = directoryLog();
  try {
    for (const id of ["../../escape", "../me", "nested/id", "nested\\id"]) {
      await expect(
        changeDirectoryEntry({
          action: "edit",
          id,
          kind: "project",
          said,
          status: "parked",
        })
      ).rejects.toThrow("lowercase-slug");
    }
    expect(readFileSync(outside, "utf-8")).toBe(original);
    expect(file("me.md")).toBe(meBefore);
    expect(directoryLog()).toBe(logBefore);
  } finally {
    rmSync(outside, { force: true });
  }
});
