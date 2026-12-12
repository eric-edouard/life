import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { OWNER_DATA_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { loadTruth, TRUTH } from "../../memory/identity/read-truth";
import { file, setupDirectoryRepo } from "../../test-data/directory-repo";
import { voiceServer } from "../../test-data/store-fixtures";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { automaticLanguageModeOf } from "../setup/computer";
import { setupLanguages } from "../setup/setup-languages";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "./change-directory-entry";

setupDirectoryRepo();
const said = "Add it, please.";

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
