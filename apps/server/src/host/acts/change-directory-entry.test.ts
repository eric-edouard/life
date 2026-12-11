import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { git } from "../../core/git";
import { OWNER_DATA_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { loadTruth } from "../../memory/identity/read-truth";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { voiceServer } from "../../test-data/store-fixtures";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { automaticLanguageModeOf } from "../setup/computer";
import { setupLanguages } from "../setup/setup-languages";
import {
  addDirectoryEntryByHisWord,
  addOrganizationPersonByHisWord,
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "./change-directory-entry";

// The run's own copy of the made-up data (OWNER_DATA_DIR): backed up, made a repo, put back.
const TRUTH = join(OWNER_DATA_DIR, "truth");
const BACKUP = `${TRUTH}.backup`;
const file = (p: string): string => readFileSync(join(TRUTH, p), "utf8");
const log = (): string =>
  git(OWNER_DATA_DIR, ["log", "--format=%B"]).stdout.toString();

beforeAll(() => {
  cpSync(TRUTH, BACKUP, { recursive: true });
  git(OWNER_DATA_DIR, ["init", "-q"]);
  git(OWNER_DATA_DIR, ["config", "user.name", "t"]);
  git(OWNER_DATA_DIR, ["config", "user.email", "t@example.test"]);
  git(OWNER_DATA_DIR, ["add", "truth"]);
  git(OWNER_DATA_DIR, ["commit", "-q", "-m", "start"]);
});
afterAll(() => {
  rmSync(join(OWNER_DATA_DIR, ".git"), { force: true, recursive: true });
  rmSync(TRUTH, { force: true, recursive: true });
  cpSync(BACKUP, TRUTH, { recursive: true });
  rmSync(BACKUP, { force: true, recursive: true });
});

const said = "Add it, please.";
const OLD_LANGUAGE = /^\s+language:/mu;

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
    changeDirectoryEntry({ action: "edit", id: "nobody", kind: "person", said })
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
  expect(log()).toContain("Truth, by his words: edit person lea-martin");
  expect(log()).toContain(said);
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

test("a new person he names answering a check is added with their name's id, numbered past one taken, and committed with his tap (life#721)", async (): Promise<void> => {
  const tap = (n: string): Promise<string> =>
    addDirectoryEntryByHisWord("person", n, `New person: ${n}`);
  expect(await tap("Léa Fontaine")).toBe("person:lea-fontaine");
  expect(await tap("Léa Fontaine")).toBe("person:lea-fontaine-2");
  expect(await tap("มะลิ")).toBe("person:person");
  expect(file("people.yaml")).toContain("มะลิ");
  // A name with a slash, as typed on a card (his report of 22 Nov).
  expect(await tap("Zed/Zeda")).toBe("person:zed-zeda");
  expect(log()).toContain("New person: Léa Fontaine");
  // An organization's id is taken too: one id space.
  expect(await tap("Test Bakery")).toBe("person:test-bakery-2");
});

test("an organization is added and edited in full; its file is made on the first add; a clash with a person's id is refused", async (): Promise<void> => {
  rmSync(join(TRUTH, "organizations.yaml"));
  expect(
    await addDirectoryEntryByHisWord(
      "organization",
      "Test Garage",
      "New organization: Test Garage",
      { relation: "fixes his car" }
    )
  ).toBe("person:test-garage");
  await changeDirectoryEntry({
    action: "edit",
    aliases: ["The Garage"],
    domains: ["garage.example"],
    handles: { email: ["desk@garage.example"] },
    id: "test-garage",
    kind: "organization",
    people: [{ id: "test-ana", role: "mechanic" }],
    said,
  });
  // His word on one there replaces that one's role, and `until` says she left.
  await changeDirectoryEntry({
    action: "edit",
    id: "test-garage",
    kind: "organization",
    people: [{ id: "test-ana", role: "manager", until: 2025 }],
    said,
  });
  const [garage] = (await loadTruth()).organizations;
  expect(garage).toStrictEqual({
    aliases: ["The Garage"],
    domains: ["garage.example"],
    handles: { email: ["desk@garage.example"], phone: [], whatsapp: [] },
    id: "test-garage",
    name: "Test Garage",
    people: [{ id: "test-ana", role: "manager", until: 2025 }],
    projects: [],
    relation: "fixes his car",
  });
  expect(log()).toContain("Truth, by his words: edit organization test-garage");
  const before = file("organizations.yaml");
  await expect(
    changeDirectoryEntry({
      action: "add",
      id: "test-ana",
      kind: "organization",
      name: "Ana Inc",
      said,
    })
  ).rejects.toThrow("person test-ana is listed twice");
  await expect(
    changeDirectoryEntry({
      action: "edit",
      id: "test-garage",
      kind: "organization",
      people: [{ id: "nobody", role: "ghost" }],
      said,
    })
  ).rejects.toThrow("organization test-garage names unknown person nobody");
  expect(file("organizations.yaml")).toBe(before);
});

test("his picture pick on a person and an organization, through the one schema the connector takes; a source that does not exist is refused, and so is a project's member with a role", async (): Promise<void> => {
  await changeDirectoryEntry(
    DirectoryEntryChange.parse({
      action: "edit",
      id: "test-ana",
      kind: "person",
      pictureFrom: "whatsapp",
      said: "Use her WhatsApp picture.",
    })
  );
  await changeDirectoryEntry(
    DirectoryEntryChange.parse({
      action: "edit",
      id: "test-garage",
      kind: "organization",
      pictureFrom: "none",
      said: "No picture for the garage.",
    })
  );
  const truth = await loadTruth();
  expect(truth.people.find((p) => p.id === "test-ana")?.pictureFrom).toBe(
    "whatsapp"
  );
  expect(truth.organizations.find((o) => o.id === "test-garage")).toMatchObject(
    { pictureFrom: "none" }
  );
  expect(
    DirectoryEntryChange.safeParse({
      action: "edit",
      id: "test-ana",
      kind: "person",
      pictureFrom: "myspace",
      said,
    }).success
  ).toBe(false);
  await expect(
    changeDirectoryEntry({
      action: "add",
      area: "home",
      kind: "project",
      name: "Shed",
      people: [{ id: "test-ana", role: "builder" }],
      said,
    })
  ).rejects.toThrow("a project's `people` are ids");
});

test("his Yes on an at organization card adds that one member with the card's role, kept beside the others and committed with his tap; someone there already is refused, their role kept (life#874)", async (): Promise<void> => {
  const yes = (): Promise<string> =>
    addOrganizationPersonByHisWord(
      "person:test-garage",
      "person:me",
      "Owner",
      '"Yes" to "Is Test Owner at Test Garage as Owner?"'
    );
  expect(await yes()).toStartWith("Done");
  const garage = (await loadTruth()).organizations.find(
    (o) => o.id === "test-garage"
  );
  expect(garage?.people).toStrictEqual([
    { id: "test-ana", role: "manager", until: 2025 },
    { id: "me", role: "Owner" },
  ]);
  expect(log()).toContain('"Yes" to "Is Test Owner at Test Garage as Owner?"');
  await expect(yes()).rejects.toThrow("me is already at test-garage");
});

test("an edit of one handle keeps his comments and the rest of the file as written", async (): Promise<void> => {
  const id = "00000000-0000-8000-8000-0000000000b1";
  const bea = [
    "  - id: test-bea",
    "    name: Test Bea",
    "    # Owner, 1 Nov: met at the bakery.",
    "    relation: friend",
    "    aliases: [Bea, Béa]",
    "    handles:",
    "      # Owner, 2 Nov: her work address.",
    '      email: ["bea@example.test"]',
  ];
  writeFileSync(
    join(TRUTH, "people.yaml"),
    `${file("people.yaml").trimEnd()}\n${bea.join("\n")}\n  # the last line\n`
  );
  const before = file("people.yaml");
  await changeDirectoryEntry({
    action: "edit",
    handles: { voice: id },
    id: "test-bea",
    kind: "person",
    said: "Her voice is this one",
  });
  const after = file("people.yaml");
  expect(after).toBe(
    before.replace(
      `      # Owner, 2 Nov: her work address.\n      email: ["bea@example.test"]\n`,
      `      # Owner, 2 Nov: her work address.\n      email: ["bea@example.test"]\n      voice: ${id}\n`
    )
  );
  expect(
    (await loadTruth()).people.find((p) => p.id === "test-bea")?.handles.voice
  ).toBe(id);
});

test("person-languages-list: his languages are written as the list; `language` is never written", async (): Promise<void> => {
  await changeDirectoryEntry({
    action: "edit",
    id: "test-ana",
    kind: "person",
    languages: ["th", "en"],
    said,
  });
  await changeDirectoryEntry({
    action: "edit",
    id: "me",
    kind: "person",
    languages: ["en", "fr"],
    said,
  });
  const people = file("people.yaml");
  expect(people).not.toMatch(OLD_LANGUAGE);
  expect(
    (await loadTruth()).people.find((p) => p.id === "test-ana")?.languages
  ).toStrictEqual(["th", "en"]);
  expect(
    (await loadTruth()).people.find((p) => p.id === "me")?.languages
  ).toStrictEqual(["en", "fr"]);
  expect(
    DirectoryEntryChange.safeParse({
      action: "edit",
      id: "me",
      kind: "person",
      language: "fr",
      said,
    }).data
  ).not.toHaveProperty("language");
});

// Settings' Goals and About you (his yes of 9 Dec 2026): a goal removed or his goals reordered, one change replacing
// `## Goals` whole with each goal's words untouched; who he is and what Life calls him, one field per change.
test("goals are removed and reordered whole, refused unless every goal is named once, and kind `me` edits who he is", async (): Promise<void> => {
  writeFileSync(
    join(TRUTH, "me.md"),
    "# Me\n\nThe owner, in tests.\n\n## Goals\n1. Be well.\n2. Grow the shop.\n   Its notes.\n3. Learn Thai.\n\n## What Life may keep\nAll.\n"
  );
  const goals = (): string | undefined =>
    file("me.md").split("## Goals\n")[1]?.split("\n\n")[0];
  await changeDirectoryEntry({
    action: "reorder",
    kind: "goal",
    order: [3, 1, 2],
    said,
  });
  expect(goals()).toBe(
    "1. Learn Thai.\n2. Be well.\n3. Grow the shop.\n   Its notes."
  );
  await changeDirectoryEntry({
    action: "remove",
    kind: "goal",
    number: 2,
    said,
  });
  expect(goals()).toBe("1. Learn Thai.\n2. Grow the shop.\n   Its notes.");
  const before = file("me.md");
  const refused = [
    [
      { action: "reorder", kind: "goal", order: [1, 1] },
      "each of his 2 goals once",
    ],
    [
      { action: "reorder", kind: "goal", order: [2] },
      "each of his 2 goals once",
    ],
    [{ action: "remove", kind: "goal", number: 3 }, "no goal 3"],
    [{ action: "remove", id: "test-ana", kind: "person" }, "only a goal"],
    [
      { action: "edit", called: "T", kind: "me", text: "Both." },
      "one at a time",
    ],
  ] as const;
  // Each is refused before anything is written, one at a time (`inTurn`).
  await Promise.all(
    refused.map(([change, why]) =>
      expect(
        changeDirectoryEntry(DirectoryEntryChange.parse({ ...change, said }))
      ).rejects.toThrow(why)
    )
  );
  expect(file("me.md")).toBe(before);
  await changeDirectoryEntry({
    action: "edit",
    kind: "me",
    said,
    text: "The owner, who runs a shop.",
  });
  expect(file("me.md")).toStartWith(
    "# Me\n\nThe owner, who runs a shop.\n\n## Goals\n1. Learn Thai."
  );
  await changeDirectoryEntry({
    action: "edit",
    called: "Tee",
    kind: "me",
    said,
  });
  expect((await loadTruth()).people.find((p) => p.id === "me")?.called).toBe(
    "Tee"
  );
});

test("an empty Goals section stays itself beside a later numbered list, and who he is is made when me.md has none", async (): Promise<void> => {
  writeFileSync(
    join(TRUTH, "me.md"),
    "# Me\n\n## Goals\n\n## What Life may keep\n1. Nothing medical.\n"
  );
  await changeDirectoryEntry({
    action: "reorder",
    kind: "goal",
    order: [],
    said,
  });
  expect(file("me.md")).toBe(
    "# Me\n\n## Goals\n\n## What Life may keep\n1. Nothing medical.\n"
  );
  await expect(
    changeDirectoryEntry({ action: "edit", kind: "me", said, text: "  " })
  ).rejects.toThrow("needs words");
  await changeDirectoryEntry({
    action: "edit",
    kind: "me",
    said,
    text: "The owner, who runs a shop.",
  });
  expect(file("me.md")).toBe(
    "# Me\n\nThe owner, who runs a shop.\n\n## Goals\n\n## What Life may keep\n1. Nothing medical.\n"
  );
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

test("owner-languages-voice-sync: owner languages reconcile unpinned voice, respect a pin, and survive offline voice", async (): Promise<void> => {
  const before = file("people.yaml");
  const originalVoice = settings().voice;
  const server = voiceServer({ "/switches": () => ({}) });
  try {
    setSettings({ voice: { ...settings().voice, transcriber: undefined } });
    await changeDirectoryEntry({
      action: "edit",
      id: "me",
      kind: "person",
      languages: ["en"],
      said,
    });
    expect(server.seen.at(-1)?.body).toMatchObject({
      transcriber: automaticLanguageModeOf(["en"]),
    });
    setSettings({ voice: { ...settings().voice, transcriber: "speech" } });
    const calls = server.seen.length;
    await changeDirectoryEntry({
      action: "edit",
      id: "me",
      kind: "person",
      languages: ["th"],
      said,
    });
    expect(server.seen).toHaveLength(calls);
    expect(settings().voice?.transcriber).toBe("speech");
    setSettings({
      voice: {
        ...settings().voice,
        transcriber: undefined,
        url: "http://127.0.0.1:1",
      },
    });
    expect(
      await changeDirectoryEntry({
        action: "edit",
        id: "me",
        kind: "person",
        languages: ["fr"],
        said,
      })
    ).toStartWith("Done:");
    expect(
      (await loadTruth(OWNER_DATA_DIR)).people.find(
        (person) => person.id === "me"
      )?.languages
    ).toStrictEqual(["fr"]);
  } finally {
    server.close();
    setSettings({ voice: originalVoice ?? null });
    writeFileSync(join(TRUTH, "people.yaml"), before);
  }
});

test("setup-languages-directory: setup stores real codes, preserves pins and never puts Other into truth", async (): Promise<void> => {
  const before = file("people.yaml");
  const originalVoice = settings().voice;
  const server = voiceServer({ "/switches": () => ({}) });
  let starts = 0;
  const startVoice = async (): Promise<number> => {
    starts += 1;
    expect(
      (await loadTruth(OWNER_DATA_DIR)).people.find(
        (person) => person.id === "me"
      )?.languages
    ).not.toContain("und");
    return 0;
  };
  try {
    setSettings({ voice: { ...settings().voice, transcriber: "speech" } });
    expect(await setupLanguages('["English", "Thai"]', startVoice)).toBe(0);
    expect(
      (await loadTruth(OWNER_DATA_DIR)).people.find(
        (person) => person.id === "me"
      )?.languages
    ).toStrictEqual(["en", "th"]);
    expect(settings().voice?.transcriber).toBe("speech");
    expect(await setupLanguages('["English", "Other"]', startVoice)).toBe(0);
    expect(
      (await loadTruth(OWNER_DATA_DIR)).people.find(
        (person) => person.id === "me"
      )?.languages
    ).toStrictEqual(["en"]);
    expect(settings().voice?.transcriber).toBe("scribe");
    const realLanguages = file("people.yaml");
    expect(await setupLanguages('["Other"]', startVoice)).toBe(0);
    expect(file("people.yaml")).toBe(realLanguages);
    expect(await setupLanguages('["English"]', startVoice)).toBe(0);
    expect(settings().voice?.transcriber).toBeUndefined();
    expect(server.seen.at(-1)?.body).toMatchObject({
      transcriber: automaticLanguageModeOf(["en"]),
    });
    await expect(
      setupLanguages('["Made up language"]', startVoice)
    ).rejects.toThrow("Unknown setup language");
    await expect(setupLanguages("[]", startVoice)).rejects.toThrow();
    expect(file("people.yaml")).toBe(realLanguages);
    expect(starts).toBe(4);
  } finally {
    server.close();
    setSettings({ voice: originalVoice ?? null });
    writeFileSync(join(TRUTH, "people.yaml"), before);
  }
});

test("voice-unconfigured-preserves-mode: launches without owner languages send no automatic cloud transcriber", async (): Promise<void> => {
  const before = file("people.yaml");
  const originalVoice = settings().voice;
  const server = voiceServer({ "/switches": () => ({}) });
  try {
    const truth = parse(before) as {
      people: { id: string; languages?: string[] }[];
    };
    for (const person of truth.people) {
      if (person.id === "me") {
        person.languages = undefined;
      }
    }
    writeFileSync(join(TRUTH, "people.yaml"), stringify(truth));
    setSettings({ voice: { ...settings().voice, transcriber: undefined } });
    expect(await reconcileVoiceSwitches(settings(), { tries: 1 })).toBe(true);
    expect(server.seen.at(-1)?.body).not.toHaveProperty("transcriber");
    setSettings({ voice: { ...settings().voice, transcriber: "local" } });
    expect(await reconcileVoiceSwitches(settings(), { tries: 1 })).toBe(true);
    expect(server.seen.at(-1)?.body).toMatchObject({ transcriber: "local" });
  } finally {
    server.close();
    setSettings({ voice: originalVoice ?? null });
    writeFileSync(join(TRUTH, "people.yaml"), before);
  }
});

test("owner-me-languages-refused: about and called never silently drop a language change", async (): Promise<void> => {
  const before = file("me.md");
  await expect(
    changeDirectoryEntry({
      action: "edit",
      kind: "me",
      languages: ["en"],
      said,
      text: "A new description",
    })
  ).rejects.toThrow("languages use kind `person`");
  await expect(
    changeDirectoryEntry({
      action: "edit",
      called: "Owner",
      kind: "me",
      languages: ["en"],
      said,
    })
  ).rejects.toThrow("languages use kind `person`");
  expect(file("me.md")).toBe(before);
});
