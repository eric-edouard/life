import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setupDirectoryRepo } from "../../test-data/directory-repo";
import { changeDirectoryEntry } from "./change-directory-entry";
import type { ContactAddition } from "./save-in-contacts";
import { saveInContacts } from "./save-in-contacts";

setupDirectoryRepo();
const said = "Her number is new, please keep it.";
const dir = mkdtempSync(join(tmpdir(), "life-contacts-"));
afterAll(() => {
  rmSync(dir, { force: true, recursive: true });
});

const asked: ContactAddition[] = [];
const save = (a: ContactAddition): Promise<string> => {
  asked.push(a);
  return Promise.resolve("Also in Contacts, on a new card.");
};

test("a number or address he gives for a person goes to Contacts once, with the handles they already had; nothing else does", async (): Promise<void> => {
  const nina = { id: "nina-example", kind: "person", said } as const;
  const change = (c: Parameters<typeof changeDirectoryEntry>[0]) =>
    changeDirectoryEntry(c, save);
  expect(
    await change({
      ...nina,
      action: "add",
      handles: { phone: ["+33600000002"], whatsapp: ["+33600000002"] },
      name: "Nina Example",
    })
  ).toBe("Done: add person nina-example. Also in Contacts, on a new card.");
  await change({
    ...nina,
    action: "edit",
    handles: {
      email: ["nina@example.com"],
      phone: ["+33600000002"],
    },
  });
  // No handle, the same again, an organization's and his own: none of them goes.
  await change({ ...nina, action: "edit", relation: "a friend" });
  await change({
    ...nina,
    action: "edit",
    handles: { email: ["nina@example.com"] },
    relation: "a good friend",
  });
  await change({
    action: "add",
    handles: { phone: ["+33600000003"] },
    kind: "organization",
    name: "Example Garage",
    said,
  });
  await change({
    action: "edit",
    handles: { phone: ["+33600000004"] },
    id: "me",
    kind: "person",
    said,
  });
  expect(asked).toStrictEqual([
    {
      emails: [],
      known: [],
      name: "Nina Example",
      phones: ["+33600000002"],
    },
    {
      emails: ["nina@example.com"],
      known: ["+33600000002"],
      name: "Nina Example",
      phones: [],
    },
  ]);
});

/** A helper that keeps what it was given and answers `line`, exiting `code`. */
const helperOf = (line: string, code = 0): string => {
  const path = join(dir, `helper-${Bun.hash(line + String(code))}`);
  writeFileSync(
    path,
    `#!/bin/sh\ncat > ${join(dir, "given")}\necho '${line}'\necho broken >&2\nexit ${code}\n`
  );
  chmodSync(path, 0o755);
  return path;
};
const addition = {
  emails: [],
  known: [],
  name: "Nina Example",
  phones: ["+33600000002"],
};

test.skipIf(process.platform === "win32")(
  "what the receipt says of Contacts is what the helper answered, and a failure is said, never thrown",
  async (): Promise<void> => {
    expect(await saveInContacts(addition, helperOf('{"status":"added"}'))).toBe(
      "Also added to their card in Contacts."
    );
    expect(JSON.parse(readFileSync(join(dir, "given"), "utf-8"))).toStrictEqual(
      addition
    );
    expect(
      await saveInContacts(addition, helperOf('{"status":"no_access"}'))
    ).toContain("no access");
    expect(await saveInContacts(addition, helperOf("not json"))).toStartWith(
      "Not in Contacts"
    );
    expect(await saveInContacts(addition, helperOf("", 1))).toBe(
      "Not in Contacts: broken"
    );
    expect(await saveInContacts(addition, join(dir, "gone"))).toStartWith(
      "Not in Contacts"
    );
  }
);

test("where there is no Mac helper the receipt says so", async (): Promise<void> => {
  expect(await saveInContacts(addition, "")).toBe(
    "Not in Contacts: only Life on a Mac saves there."
  );
});
