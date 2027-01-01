import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { listNotificationSounds } from "../../core/notification-sounds";
import * as readPeopleModule from "../../memory/people/read-people";
import {
  chatMessage,
  fakeMessaging,
  fakePeople,
} from "../../test-data/messaging-fake";
import { CHAT_MARKS, changeLocalChatState } from "./chat-marks";
import { readOwnSounds } from "./own-sounds";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const TAP = { clientId: "phone" } as const;
const reset = () => {
  rmSync(CHAT_MARKS, { force: true });
};
beforeEach(reset);
afterEach(reset);

test("whoever has a sound of their own is listed by name, and nobody hidden is", async () => {
  const whatsapp = fakeMessaging([
    { chat: "one", members: ["+15550100001"], name: "Cedar" },
    { chat: "two", members: ["+15550100002"], name: "Alder" },
    {
      chat: "crew",
      isGroup: true,
      members: ["+15550100001", "+15550100002"],
      name: "Crew",
    },
  ]);
  for (const chat of ["one", "two", "crew"]) {
    whatsapp.add(
      chat,
      chatMessage({
        at: "2026-12-31T11:00:00.000Z",
        chat,
        id: chat,
        sender: "+15550100002",
        text: "Hello",
      })
    );
  }
  const messagingOf = (source: string) =>
    source === "whatsapp" ? whatsapp.reads : undefined;
  const made = fakePeople(
    { "+15550100001": "person:cedar", "+15550100002": "person:alder" },
    { "person:alder": { name: "Alder" }, "person:cedar": { name: "Cedar" } }
  );
  const real = await readPeopleModule.readPeople();
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    ...real,
    canon: (ref: string) => ref,
    partyOf: made.partyOf,
    resolve: made.resolve,
  });
  const change = (c: Parameters<typeof changeLocalChatState>[0]) =>
    changeLocalChatState(c, TAP, messagingOf, (r) => r);
  const [first, second] = listNotificationSounds();
  const [a, b] = [first?.id ?? "", second?.id ?? ""];
  try {
    expect(await readOwnSounds(NOW, messagingOf)).toEqual({
      chats: [],
      people: [],
      sources: {},
    });
    await change({ sound: a, source: "whatsapp" });
    // A network's sound alone needs nobody's name.
    people.mockClear();
    expect((await readOwnSounds(NOW, messagingOf)).sources).toEqual({
      whatsapp: a,
    });
    expect(people).not.toHaveBeenCalled();

    await change({ person: "person:cedar", sound: b });
    await change({ person: "person:alder", sound: "default" });
    await change({
      chats: [{ chat: "chat:whatsapp|two" }, { chat: "chat:whatsapp|crew" }],
      sound: a,
    });
    const all = await readOwnSounds(NOW, messagingOf);
    expect(all.people.map((p) => [p.name, p.sound])).toEqual([
      ["Alder", "default"],
      ["Cedar", b],
    ]);
    expect(all.chats.map((c) => [c.name, c.source, c.isGroup])).toEqual([
      ["Alder", "whatsapp", false],
      ["Crew", "whatsapp", true],
    ]);

    // Hidden, Alder leaves with the chat that is only with them; the group stays.
    await change({ hiddenInLife: true, person: "person:alder" });
    const shown = await readOwnSounds(NOW, messagingOf);
    expect(shown.people.map((p) => p.name)).toEqual(["Cedar"]);
    expect(shown.chats.map((c) => c.name)).toEqual(["Crew"]);

    await change({ person: "person:cedar", sound: null });
    expect((await readOwnSounds(NOW, messagingOf)).people).toEqual([]);
  } finally {
    people.mockRestore();
  }
});
