import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadTruth, TRUTH } from "../../memory/identity/read-truth";
import {
  directoryLog,
  file,
  setupDirectoryRepo,
} from "../../test-data/directory-repo";
import {
  addDirectoryEntryByHisWord,
  addOrganizationPersonByHisWord,
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "./change-directory-entry";

setupDirectoryRepo();
const said = "Add it, please.";
const OLD_LANGUAGE = /^\s+language:/mu;

test("a new person he names answering a check is added with their name's id, numbered past one taken, and committed with his tap (life#721)", async (): Promise<void> => {
  const tap = (n: string): Promise<string> =>
    addDirectoryEntryByHisWord("person", n, `New person: ${n}`);
  expect(await tap("Léa Fontaine")).toBe("person:lea-fontaine");
  expect(await tap("Léa Fontaine")).toBe("person:lea-fontaine-2");
  expect(await tap("มะลิ")).toBe("person:person");
  expect(file("people.yaml")).toContain("มะลิ");
  // A name with a slash, as typed on a card (his report of 22 Nov).
  expect(await tap("Zed/Zeda")).toBe("person:zed-zeda");
  expect(directoryLog()).toContain("New person: Léa Fontaine");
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
    handles: { email: ["service@garage.example"] },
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
    handles: { email: ["service@garage.example"], phone: [], whatsapp: [] },
    id: "test-garage",
    name: "Test Garage",
    people: [{ id: "test-ana", role: "manager", until: 2025 }],
    projects: [],
    relation: "fixes his car",
  });
  expect(directoryLog()).toContain(
    "Truth, by his words: edit organization test-garage"
  );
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
      pictureFrom: "MySpace",
      said,
    }).success
  ).toBe(false);
  await expect(
    changeDirectoryEntry({
      action: "edit",
      id: "test-ana",
      kind: "person",
      pictureFrom: "myspace",
      said,
    })
  ).rejects.toThrow("not a known source");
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
  expect(directoryLog()).toContain(
    '"Yes" to "Is Test Owner at Test Garage as Owner?"'
  );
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
