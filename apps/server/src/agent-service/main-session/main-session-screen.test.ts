import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as readPeopleModule from "../../memory/people/read-people";
import * as sourcesModule from "../../memory/units/sources";
import {
  chatMessage,
  fakeMessaging,
  fakePeople,
} from "../../test-data/messaging-fake";
import { seedMatterEvents } from "../../test-data/test-matters";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { readOpenName, screenLinesOf } from "./main-session-screen";

// What the page open on his phone is called, read from its ref alone. Made-up people, chats and matters.

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

const MAI = "@mai:life.local";
const line = fakeMessaging([
  { chat: "!mai:life.local", members: [MAI] },
  {
    chat: "!trip:life.local",
    isGroup: true,
    members: [MAI, "@kit:life.local"],
    name: "Trip",
  },
]);

for (const chat of ["!mai:life.local", "!trip:life.local"]) {
  line.add(
    chat,
    chatMessage({ at: "2026-12-24T08:00:00.000Z", chat, id: `line:${chat}/1` })
  );
}

const withSources = async () => {
  const real = await readPeopleModule.readPeople();
  const people = fakePeople(
    { [MAI]: "person:mai-example" },
    { "person:mai-example": { name: "Mai Example" } }
  );
  const source = sourcesModule.sourceByName("line");
  if (!source) {
    throw new Error("no LINE source");
  }
  const fake = { ...source, messaging: line.reads };
  spies.push(
    spyOn(sourcesModule, "enabledSources").mockReturnValue([fake]),
    spyOn(sourcesModule, "readySources").mockReturnValue([fake]),
    spyOn(readPeopleModule, "readPeople").mockResolvedValue({
      ...real,
      partyOf: people.partyOf,
      resolve: people.resolve,
    })
  );
};

test("the matter, person or chat open on his screen comes with its name, from its ref alone", async () => {
  await withSources();
  seedMatterEvents([
    {
      at: "2026-12-24T08:00:00.000Z",
      goal: "The deposit is returned",
      id: "matter_00000000c5a1",
      matterKey: "matter_00000000c5a1",
      primary: { at: "2026-12-24T08:00:00.000Z", ref: "msg:line|c5a1" },
      title: "Deposit",
    },
  ]);
  const nameOf = (open: string) => readOpenName({ open });
  expect(await nameOf("matter_00000000c5a1")).toBe("Deposit");
  expect(await nameOf("person:mai-example")).toBe("Mai Example");
  expect(await nameOf("chat:line|!mai:life.local")).toBe("Mai Example");
  expect(await nameOf("chat:line|!trip:life.local")).toBe("Trip");
  // Unknown, malformed or named by his phone already: no name of ours.
  expect(await nameOf("matter_00000000dead")).toBeUndefined();
  expect(await nameOf("chat:line|!nobody:life.local")).toBeUndefined();
  expect(await nameOf("card:a")).toBeUndefined();
  expect(
    await readOpenName({ open: "matter_00000000c5a1", title: "Deposit" })
  ).toBeUndefined();
  expect(await readOpenName(undefined)).toBeUndefined();

  const [said] = screenLinesOf(
    openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-screen-")), "d.sqlite")
    ),
    { open: "chat:line|!trip:life.local" },
    () => new Map(),
    "Trip"
  );
  expect(said).toContain('{"name":"Trip","open":"chat:line|!trip:life.local"}');
});

test("a name that is slow or fails never holds or breaks the ask", async () => {
  await withSources();
  const person = { open: "person:mai-example" };
  const people = spyOn(readPeopleModule, "readPeople");
  people.mockReturnValue(Promise.withResolvers<never>().promise);
  expect(await readOpenName(person)).toBeUndefined();
  people.mockRejectedValue(new Error("no people"));
  expect(await readOpenName(person)).toBeUndefined();
});
