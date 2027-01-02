import { expect, test } from "bun:test";

import type { SendPath } from "../../sources/shared/chat-contract";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { StoredDraft } from "../asks/draft";
import { sendBubbles, readPathRefusal } from "./draft-send-parts";

// His edit card's send (`replacesMessage`): the new text through the path's `edit`, never a new message.

const draft = {
  channel: "line",
  chat: "!mai",
  replacesMessage: "line:!mai/7",
  text: "See you at 9",
  to: "Mai",
} as StoredDraft;

const stubSendPath = (over: Partial<SendPath>): SendPath => ({
  block: () => Promise.resolve(undefined),
  holds: (chats) => chats,
  limitMs: () => 30_000,
  refusal: () => Promise.resolve(undefined),
  send: () => Promise.resolve(["$new"]),
  takes: () => ({
    ...NO_MESSAGE_ACTS,
    file: false,
    mentions: false,
    reaction: false,
    reply: false,
  }),
  ...over,
});

const pathWith = (edit: boolean) => {
  const calls: unknown[][] = [];
  const path = stubSendPath({
    send: (...a) => {
      calls.push(["send", ...a]);
      return Promise.resolve(["$new"]);
    },
    takes: () => ({
      ...NO_MESSAGE_ACTS,
      edit: edit ? { maxAgeS: 900 } : false,
      file: false,
      mentions: false,
      reaction: false,
      reply: false,
    }),
    ...(edit
      ? {
          edit: (...a) => {
            calls.push(["edit", ...a]);
            return Promise.resolve();
          },
        }
      : {}),
  });
  return { calls, path };
};

test("an edit card goes as one edit of his message, its id the send's; a chat that takes no edit refuses it", async () => {
  const { calls, path } = pathWith(true);
  const steps: string[] = [];
  expect(
    await sendBubbles(draft, "dec_1", {
      paths: [],
      check: () => Promise.resolve(),
      onStep: (s) => {
        steps.push(s);
      },
      path,
    })
  ).toEqual(["line:!mai/7"]);
  expect(calls).toEqual([
    [
      "edit",
      "!mai",
      "line:!mai/7",
      "See you at 9",
      { onBody: expect.any(Function) as unknown, preserveLiteral: false },
    ],
  ]);
  expect(steps).toEqual(["handed", "confirmed"]);
  expect(await readPathRefusal(pathWith(false).path, draft)).toBe(
    "this chat allows no editing"
  );
});

test("every id is told once, when the last bubble's last message is taken", async () => {
  const told: string[][] = [];
  let sends = 0;
  const path = Object.assign(pathWith(true).path, {
    block: () => Promise.resolve(undefined),
    send: (
      _d: unknown,
      _txn: string,
      onHanded?: (ids?: readonly string[], isLast?: boolean) => void
    ) => {
      sends += 1;
      const ids = [`$${sends}a`, `$${sends}b`];
      onHanded?.(ids.slice(0, 1), false);
      expect(told).toEqual([]);
      onHanded?.(ids.slice(1), true);
      return Promise.resolve(ids);
    },
  });
  await sendBubbles(
    {
      bubbles: ["Hi", "See you at 8"],
      channel: "line",
      chat: "!mai",
      to: "Mai",
    },
    "dec_3",
    {
      check: () => Promise.resolve(),
      onAllHanded: (ids) => {
        told.push([...ids]);
      },
      path,
      paths: [],
    }
  );
  expect(told).toEqual([["$1a", "$1b", "$2a", "$2b"]]);
});

test("draft-shown-twice: a bubble's id goes with its handed step, before the path's wait for the confirm", async () => {
  const steps: [string, unknown][] = [];
  const path = stubSendPath({
    send: (_d, _txn, onHanded) => {
      onHanded?.(["line:!mai/8"]);
      return Promise.resolve(["line:!mai/8"]);
    },
  });
  await sendBubbles(
    {
      channel: "line",
      chat: "!mai",
      text: "On my way",
      to: "Mai",
    },
    "dec_2",
    {
      paths: [],
      check: () => Promise.resolve(),
      onStep: (s, detail) => {
        steps.push([s, detail]);
      },
      path,
    }
  );
  expect(steps).toEqual([
    ["handed", { eventId: "line:!mai/8" }],
    ["confirmed", { eventId: "line:!mai/8" }],
  ]);
});
