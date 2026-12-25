import { describe, expect, it, onTestFinished, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parse, stringify } from "yaml";

import { OWNER_DATA_DIR } from "../../core/paths";
import { Settings, setSettings, settings } from "../../core/settings";
import {
  loadTruth,
  readOwnerEntry,
  TRUTH,
} from "../../memory/identity/read-truth";
import { file, setupDirectoryRepo } from "../../test-data/directory-repo";
import { voiceServer } from "../../test-data/store-fixtures";
import { isCloudVoiceAuthorized } from "../platform/computer";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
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

/** One change as a client sends it. */
const send = (change: Record<string, unknown>): Promise<string> =>
  changeDirectoryEntry(DirectoryEntryChange.parse({ ...change, said }));

/** `me.md` holding `text`, with projects shop and farm in his directory, until the test ends. */
async function withGoalsAndProjects(text: string): Promise<void> {
  const before = file("me.md");
  const projects = ["farm", "shop"].map((id) =>
    join(TRUTH, "projects", `${id}.md`)
  );
  const areas = file("areas.yaml");
  onTestFinished(() => {
    writeFileSync(join(TRUTH, "me.md"), before);
    writeFileSync(join(TRUTH, "areas.yaml"), areas);
    for (const p of projects) {
      rmSync(p, { force: true });
    }
  });
  await send({ action: "add", kind: "area", name: "Trade" });
  await send({ action: "add", area: "trade", kind: "project", name: "Shop" });
  await send({ action: "add", area: "trade", kind: "project", name: "Farm" });
  writeFileSync(join(TRUTH, "me.md"), text);
}

const THREE_GOALS =
  "# Me\n\n## Goals\n1. Grow the shop. (`shop`, `farm`)\n2. Open `farm` this year.\n3. Learn Thai.\n";
const goalsFile = (...goals: string[]): string =>
  `# Me\n\n## Goals\n${goals.map((g, i) => `${i + 1}. ${g}\n`).join("")}`;

// life#5096 (23 Dec 2026): his app shows a goal without its project ids, so rewording one dropped its projects.
test("rewording a goal keeps the projects it names, unless the change names them", async (): Promise<void> => {
  await withGoalsAndProjects(THREE_GOALS);
  // What his app sends today: the number and the words, no ids.
  await send({
    action: "edit",
    kind: "goal",
    number: 1,
    text: "Grow the shop well.",
  });
  await send({
    action: "edit",
    kind: "goal",
    number: 2,
    text: "Open farm next year.",
  });
  await send({
    action: "edit",
    kind: "goal",
    number: 3,
    text: "Learn Thai well.",
  });
  expect(file("me.md")).toBe(
    goalsFile(
      "Grow the shop well. (`shop`, `farm`)",
      "Open farm next year. (`farm`)",
      "Learn Thai well."
    )
  );
  await send({
    action: "edit",
    kind: "goal",
    number: 1,
    text: "Grow the shop. (`shop`)",
  });
  await send({
    action: "edit",
    kind: "goal",
    number: 2,
    projects: [],
    text: "Rest.",
  });
  await send({
    action: "edit",
    kind: "goal",
    number: 3,
    projects: ["farm"],
    text: "Learn Thai.",
  });
  expect(file("me.md")).toBe(
    goalsFile("Grow the shop. (`shop`)", "Rest.", "Learn Thai. (`farm`)")
  );
});

// #5110's review: Life's refs are written `project:<id>`; one written as given reads back as no project, and a line
// break in one would add a goal and a section.
test("a goal's projects are bare ids: anything else is refused, me.md untouched", async (): Promise<void> => {
  await withGoalsAndProjects(THREE_GOALS);
  const refused = [
    "project:farm",
    "Farm",
    "farm`)\n2. Another\n## Notes",
    "farm\n",
  ].flatMap((id) => [
    { action: "edit", number: 1, projects: [id], text: "Grow well." },
    { action: "add", projects: [id], text: "Grow well." },
  ]);
  await Promise.all(
    refused.map((change) =>
      expect(send({ ...change, kind: "goal" })).rejects.toThrow(
        "`projects` takes bare project ids"
      )
    )
  );
  expect(file("me.md")).toBe(THREE_GOALS);
  await expect(
    send({
      action: "edit",
      kind: "goal",
      number: 1,
      projects: ["ghost"],
      text: "Grow well.",
    })
  ).rejects.toThrow("unknown project ghost");
  expect(file("me.md")).toBe(THREE_GOALS);
});

test("projects named under a goal are kept, replaced or dropped with the rest, his notes left as they read", async (): Promise<void> => {
  const goals =
    "# Me\n\n## Goals\n1. Grow.\n   Ask `shop` first.\n   (`farm`)\n2. Rest.\n";
  await withGoalsAndProjects(goals);
  const edit = async (change: object): Promise<string> => {
    writeFileSync(join(TRUTH, "me.md"), goals);
    await send({
      action: "edit",
      kind: "goal",
      number: 1,
      text: "Grow well.",
      ...change,
    });
    return file("me.md").split("## Goals\n")[1] ?? "";
  };
  expect(await edit({})).toBe(
    "1. Grow well.\n   Ask `shop` first.\n   (`farm`)\n2. Rest.\n"
  );
  expect(await edit({ projects: [] })).toBe(
    "1. Grow well.\n   Ask shop first.\n2. Rest.\n"
  );
  expect(await edit({ projects: ["farm"] })).toBe(
    "1. Grow well. (`farm`)\n   Ask shop first.\n2. Rest.\n"
  );
  expect(await edit({ text: "Grow `shop` well." })).toBe(
    "1. Grow `shop` well.\n   Ask `shop` first.\n2. Rest.\n"
  );
});

// #5110's review: read from me.md itself, the words carry their ids; and a first goal he indented is a goal too, so the
// number his app shows and the line written are the same goal.
test("a goal shown is found by its words however they were read, at the number his app gives it", async (): Promise<void> => {
  await withGoalsAndProjects(
    "# Me\n\n## Goals\n\n 1. Grow. (`shop`)\n2. Rest.\n3. Read.\n"
  );
  await send({
    action: "edit",
    goalsShown: ["Rest."],
    kind: "goal",
    number: 2,
    text: "Rest more.",
  });
  await send({
    action: "edit",
    goalsShown: ["1. Grow. (`shop`)"],
    kind: "goal",
    number: 1,
    text: "Grow well.",
  });
  await send({
    action: "reorder",
    goalsShown: ["Grow well.", "Rest more.", "Read."],
    kind: "goal",
    order: [3, 1, 2],
  });
  expect(file("me.md")).toBe(
    "# Me\n\n## Goals\n\n1. Read.\n2. Grow well. (`shop`)\n3. Rest more.\n"
  );
});

// life#5096: a list read before his goals changed elsewhere named another goal by the same number.
test("a goal that moved or changed since he saw it is refused, never the one now at its number", async (): Promise<void> => {
  const before = file("me.md");
  onTestFinished(() => {
    writeFileSync(join(TRUTH, "me.md"), before);
  });
  const now = goalsFile("Learn Thai.", "Be well.", "Read more.");
  writeFileSync(join(TRUTH, "me.md"), now);
  const stale = [
    { action: "edit", goalsShown: ["Be well."], number: 1, text: "Be fit." },
    { action: "remove", goalsShown: ["Be well."], number: 1 },
    { action: "remove", goalsShown: ["Be well."], number: 4 },
    { action: "remove", goalsShown: [], number: 1 },
    {
      action: "reorder",
      goalsShown: ["Be well.", "Learn Thai.", "Read more."],
      order: [2, 1, 3],
    },
  ];
  // Each is refused before anything is written, one at a time (`inTurn`).
  await Promise.all(
    stale.map((change) =>
      expect(send({ ...change, kind: "goal" })).rejects.toThrow(
        "his goals changed since they were read"
      )
    )
  );
  expect(file("me.md")).toBe(now);
  await send({
    action: "reorder",
    goalsShown: ["Learn Thai.", "Be well.", "Read more."],
    kind: "goal",
    order: [2, 1, 3],
  });
  await send({
    action: "edit",
    goalsShown: ["Be well."],
    kind: "goal",
    number: 1,
    text: "Be fit.",
  });
  await send({
    action: "remove",
    goalsShown: ["Read more."],
    kind: "goal",
    number: 3,
  });
  expect(file("me.md")).toBe(goalsFile("Be fit.", "Learn Thai."));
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

test("owner-languages-voice-sync: editing owner languages alone never grants cloud transcription or pushes cloud switches", async (): Promise<void> => {
  const before = file("people.yaml");
  const originalVoice = settings().voice;
  const server = voiceServer({ "/switches": () => ({}) });
  try {
    setSettings({ voice: { ...settings().voice, transcriber: undefined } });
    await changeDirectoryEntry({
      action: "edit",
      id: "me",
      kind: "person",
      languages: ["en", "th", "ja"],
      said,
    });
    expect(server.seen).toHaveLength(0);
    expect(settings().voice?.transcriber).toBeUndefined();
    expect(await reconcileVoiceSwitches(settings(), { tries: 1 })).toBe(true);
    expect(server.seen.at(-1)?.body).toMatchObject({ transcriber: "local" });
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

const readOwnerTruthLanguages = async () =>
  (await loadTruth(OWNER_DATA_DIR)).people.find((person) => person.id === "me")
    ?.languages;

async function withSetupVoiceFixture(
  openRouterKey: string,
  fn: (server: ReturnType<typeof voiceServer>) => Promise<void>
): Promise<void> {
  const [before, originalVoice, prevKey, server] = [
    file("people.yaml"),
    settings().voice,
    Bun.env.OPENROUTER_API_KEY,
    voiceServer({ "/switches": () => ({}) }),
  ];
  Bun.env.OPENROUTER_API_KEY = openRouterKey;
  try {
    await fn(server);
  } finally {
    Bun.env.OPENROUTER_API_KEY = prevKey;
    server.close();
    setSettings({ voice: originalVoice ?? null });
    writeFileSync(join(TRUTH, "people.yaml"), before);
  }
}

describe("displayed speech scope", (): void => {
  it("setup-speech-scope: a changed capability or missing choice cannot authorize a recording", async (): Promise<void> => {
    await withSetupVoiceFixture("sk-or-setup-test", async (server) => {
      const before = file("people.yaml");
      const choice = settings().voice?.transcriber;
      let starts = 0;
      const start = (): Promise<0> => {
        starts += 1;
        return Promise.resolve(0);
      };
      const runtime = { capable: false };
      await expect(
        setupLanguages('["English"]', "local", start, runtime)
      ).rejects.toThrow("Transcription settings changed");
      await expect(
        setupLanguages('["English","Other"]', "hybrid", start, runtime)
      ).rejects.toThrow("Transcription settings changed");
      await expect(
        setupLanguages('["English"]', "", start, runtime)
      ).rejects.toThrow("Transcription settings changed");
      expect([
        file("people.yaml"),
        settings().voice?.transcriber,
        starts,
        server.seen,
      ]).toStrictEqual([before, choice, 0, []]);
    });
  });
});

describe("setup languages absent key", (): void => {
  test("setup-languages-absent-key: cloud setup refuses without OpenRouter key while local-only works", async (): Promise<void> => {
    await withSetupVoiceFixture("", async (server) => {
      let starts = 0;
      const startVoice = () => {
        starts += 1;
        return Promise.resolve(0);
      };
      await expect(
        setupLanguages('["English", "Thai"]', "hybrid", startVoice, {
          capable: true,
        })
      ).rejects.toThrow("Connect OpenRouter");
      await expect(
        setupLanguages('["English"]', "mai", startVoice, {
          capable: false,
          windows: true,
        })
      ).rejects.toThrow("Connect OpenRouter");
      expect([
        settings().voice?.transcriber,
        starts,
        await setupLanguages('["English", "French"]', "local", startVoice, {
          capable: true,
          windows: false,
        }),
        settings().voice?.transcriber,
        server.seen.at(-1)?.body,
      ]).toMatchObject([undefined, 0, 0, "local", { transcriber: "local" }]);
    });
  });
});

describe("setup languages again", (): void => {
  test("setup-languages-again: a saved language whose pill stays ticked keeps its own code", async (): Promise<void> => {
    await withSetupVoiceFixture("sk-or-setup-test", async () => {
      const start = () => Promise.resolve(0);
      const opts = { capable: false, windows: true };
      await changeDirectoryEntry({
        action: "edit",
        id: "me",
        kind: "person",
        languages: ["pt-BR", "sw"],
        said,
      });
      await setupLanguages(
        '["Portuguese","Other","French"]',
        "mai",
        start,
        opts
      );
      expect(readOwnerEntry()?.languages).toEqual(["pt-BR", "sw", "fr"]);
      await setupLanguages('["French"]', "mai", start, opts);
      expect(readOwnerEntry()?.languages).toEqual(["fr"]);
    });
  });
});

describe("speech authorization on Windows", (): void => {
  it("setup-windows-scopes: local stays local whatever is ticked, and the mixed choice needs its language and the key", async (): Promise<void> => {
    await withSetupVoiceFixture("sk-or-setup-test", async () => {
      const save = async (names: string, mode: string) => {
        const code = await setupLanguages(
          names,
          mode,
          () => Promise.resolve(0),
          { bundled: true, capable: false, windows: true }
        );
        return [code, settings().voice?.transcriber];
      };
      expect(await save('["English","Thai"]', "local")).toEqual([0, "local"]);
      expect(isCloudVoiceAuthorized("local", true)).toBe(false);
      await expect(save('["English"]', "hybrid")).rejects.toThrow(
        "Transcription settings changed"
      );
      expect(settings().voice?.transcriber).toBe("local");
      expect(await save('["English","Thai"]', "hybrid")).toEqual([0, "hybrid"]);
      // Nothing is sent until this PC's own speech is ready to hear what stays.
      expect(isCloudVoiceAuthorized("hybrid", false)).toBe(false);
      expect(isCloudVoiceAuthorized("hybrid", true)).toBe(true);
      expect(await save('["English","Thai"]', "local")).toEqual([0, "local"]);
      Bun.env.OPENROUTER_API_KEY = "";
      await expect(save('["Thai"]', "hybrid")).rejects.toThrow(
        "Connect OpenRouter"
      );
      expect(settings().voice?.transcriber).toBe("local");
    });
  });

  it("setup-windows-save-failure: a failed change log cannot leave an MAI grant for the supervisor", async (): Promise<void> => {
    await withSetupVoiceFixture("sk-or-setup-test", async () => {
      setSettings({ voice: {} });
      const changes = await import("../health/owner-changes");
      const published: (string | undefined)[] = [];
      const log = spyOn(changes, "recordOwnerChange").mockImplementation(
        (): never => {
          published.push(settings().voice?.transcriber);
          throw new Error("change log unwritable");
        }
      );
      onTestFinished(() => log.mockRestore());
      await expect(
        setupLanguages('["Other"]', "mai", () => Promise.resolve(0), {
          capable: false,
          windows: true,
        })
      ).rejects.toThrow("change log unwritable");
      expect(published[0]).toBe("mai");
      expect(settings().voice?.transcriber).toBeUndefined();
    });
  });
});

describe("restoring the speech grant", (): void => {
  it.each(["lost reply", "startup threw", "restore failed"])(
    "setup-runtime-rollback: %s",
    async (failure): Promise<void> => {
      await withSetupVoiceFixture("sk-or-setup-test", async () => {
        setSettings({ voice: { ...settings().voice, transcriber: "local" } });
        const events: string[] = [];
        let running = "local";
        let db = "local";
        const start = (): Promise<number> => {
          running = settings().voice?.transcriber ?? "local";
          events.push(running);
          db = running;
          if (failure === "startup threw" && running === "hybrid") {
            return Promise.reject(new Error("startup failed"));
          }
          return Promise.resolve(0);
        };
        const options = {
          capable: true,
          windows: false,
          reconcile: (): Promise<boolean> =>
            Promise.resolve(db === "local" && failure !== "restore failed"),
          stopServer: (): Promise<void> => {
            events.push("stop");
            running = "off";
            return Promise.resolve();
          },
        };
        await expect(
          setupLanguages('["Other"]', "hybrid", start, options)
        ).rejects.toThrow(
          failure === "startup threw" ? "startup failed" : "not answering"
        );
        const isStopped = failure === "restore failed";
        expect([settings().voice?.transcriber, db, running]).toStrictEqual([
          "local",
          "local",
          isStopped ? "off" : "local",
        ]);
        expect(events).toStrictEqual([
          "hybrid",
          "stop",
          "local",
          ...(isStopped ? ["stop"] : []),
        ]);
      });
    }
  );
});

describe("setup languages modes and rollback", (): void => {
  test("setup-languages-directory: capable setup stores hybrid for non-local/Other without writing Other into truth", async (): Promise<void> => {
    await withSetupVoiceFixture("sk-or-setup-test", async () => {
      const startVoice = async (): Promise<number> => {
        expect(await readOwnerTruthLanguages()).not.toContain("und");
        return 0;
      };
      const mac = { capable: true, windows: false };
      expect([
        await setupLanguages('["English", "Thai"]', "hybrid", startVoice, mac),
        await readOwnerTruthLanguages(),
        settings().voice?.transcriber,
        await setupLanguages('["English", "Other"]', "hybrid", startVoice, mac),
        await readOwnerTruthLanguages(),
        settings().voice?.transcriber,
      ]).toStrictEqual([0, ["en", "th"], "hybrid", 0, ["en"], "hybrid"]);
      const realLanguages = file("people.yaml");
      expect([
        await setupLanguages('["Other"]', "hybrid", startVoice, mac),
        file("people.yaml"),
        settings().voice?.transcriber,
        await setupLanguages('["English"]', "local", startVoice, mac),
        settings().voice?.transcriber,
      ]).toStrictEqual([0, realLanguages, "hybrid", 0, "local"]);
    });
  });

  test("setup-languages-incapable-and-rollback: Windows stores mai, failed start reverts, invalid input refused", async (): Promise<void> => {
    await withSetupVoiceFixture("sk-or-setup-test", async () => {
      const ok = () => Promise.resolve(0);
      expect([
        await setupLanguages('["English", "Other"]', "mai", ok, {
          capable: false,
          windows: true,
        }),
        settings().voice?.transcriber,
        await setupLanguages('["English"]', "local", () => Promise.resolve(1), {
          stopServer: () => Promise.resolve(),
          capable: true,
          windows: false,
        }),
        settings().voice?.transcriber,
      ]).toStrictEqual([0, "mai", 1, "mai"]);
      await expect(
        setupLanguages('["Made up language"]', "local", ok)
      ).rejects.toThrow("Unknown setup language");
      await expect(setupLanguages("[]", "local", ok)).rejects.toThrow();
    });
  });
});

test("voice-unconfigured-preserves-mode: startup/reconcile with unset, legacy speech/scribe, languages, or incapable hybrid never enables cloud", async (): Promise<void> => {
  const before = file("people.yaml");
  const originalVoice = settings().voice;
  const server = voiceServer({ "/switches": () => ({}) });
  try {
    const truth = parse(before) as {
      people: { id: string; languages?: string[] }[];
    };
    for (const person of truth.people) {
      if (person.id === "me") {
        person.languages = ["en", "th", "ja"];
      }
    }
    writeFileSync(join(TRUTH, "people.yaml"), stringify(truth));
    setSettings({ voice: { ...settings().voice, transcriber: undefined } });
    expect(await reconcileVoiceSwitches(settings(), { tries: 1 })).toBe(true);
    expect(server.seen.at(-1)?.body).toMatchObject({ transcriber: "local" });
    const legacySpeech = Settings.parse({
      ...settings(),
      voice: { ...settings().voice, transcriber: "speech" },
    });
    const legacyScribe = Settings.parse({
      ...settings(),
      voice: { ...settings().voice, transcriber: "scribe" },
    });
    expect([
      legacySpeech.voice?.transcriber,
      legacyScribe.voice?.transcriber,
    ]).toStrictEqual([undefined, undefined]);
    expect(await reconcileVoiceSwitches(legacySpeech, { tries: 1 })).toBe(true);
    expect(server.seen.at(-1)?.body).toMatchObject({ transcriber: "local" });
    expect(await reconcileVoiceSwitches(legacyScribe, { tries: 1 })).toBe(true);
    expect(server.seen.at(-1)?.body).toMatchObject({ transcriber: "local" });
    setSettings({ voice: { ...settings().voice, transcriber: "hybrid" } });
    expect(
      await reconcileVoiceSwitches(settings(), { capable: false, tries: 1 })
    ).toBe(true);
    expect(server.seen.at(-1)?.body).toMatchObject({ transcriber: "local" });
    expect(
      await reconcileVoiceSwitches(settings(), { capable: true, tries: 1 })
    ).toBe(true);
    expect(server.seen.at(-1)?.body).toMatchObject({ transcriber: "hybrid" });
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

test("rewording a goal on CRLF me.md or with notes and bare number lines never repeats notes or fails (#5157)", async (): Promise<void> => {
  await withGoalsAndProjects(
    "# Me\r\n\r\n## Goals\r\n1.\r\n2. Grow the shop. (`shop`)\r\n   Check inventory.\r\n3. Rest.\r\n"
  );
  // Settings serves only the goal's own line (`Grow the shop.`), so `goalsShown` carries just that line.
  await send({
    action: "edit",
    goalsShown: ["Grow the shop."],
    kind: "goal",
    number: 1,
    text: "Grow the shop steadily.",
  });
  expect(file("me.md")).toBe(
    "# Me\n\n## Goals\n1.\n1. Grow the shop steadily. (`shop`)\n   Check inventory.\n3. Rest.\n"
  );
  await send({
    action: "reorder",
    goalsShown: ["Grow the shop steadily.", "Rest."],
    kind: "goal",
    order: [2, 1],
  });
  expect(file("me.md")).toBe(
    "# Me\n\n## Goals\n1.\n1. Rest.\n2. Grow the shop steadily. (`shop`)\n   Check inventory.\n"
  );
});
