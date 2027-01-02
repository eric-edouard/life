import { expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { HOUR } from "../../core/clock";
import { notSent } from "../../core/refused";
import {
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_EVENTS,
  OWNER_REQUEST_LAPSED,
  OWNER_REQUEST_WITHDRAWN,
} from "../../events/events";
import type { Reader } from "../../memory/corrections/visibility";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../../memory/needs-owner/answered-himself";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import type { SourceEvent } from "../../records/source";
import { pollEvents } from "./event-poll";

// RequestForOwner events through the connector's one dispatcher (`pollEvents`): his answer, a lapse or a withdrawal wakes only
// the agent that asked.

/** The reader a poll's grant names: the agent, else a plain app. */
const readerOf = (agent?: string): Reader =>
  agent !== undefined && agent !== ""
    ? { id: agent, kind: "agent" }
    : { clientId: "test", kind: "app" };

test("a request that lapsed wakes its own asker once, with what it said it takes on silence; another agent or a plain app gets nothing", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  setSystemTime(start);
  try {
    const { id } = await submitOwnerRequest("planner", {
      context: "A made-up reason to ask.",
      deadline: new Date(start.getTime() + HOUR).toISOString(),
      onSilence: "wait",
      options: [
        { id: "yes", label: "Book Kit" },
        { id: "wait", label: "Wait" },
      ],
      question: "Book Kit?",
      title: "Cheapest.",
    });
    const poll = (agent: string | undefined, cursor: string | null) =>
      pollEvents(
        { arguments: {}, cursor, name: OWNER_REQUEST_LAPSED },
        agent,
        readerOf(agent)
      );
    const first = await poll("planner", null);
    expect(first.events).toEqual([]);
    setSystemTime(new Date(start.getTime() + 2 * HOUR));
    const lapsed = await poll("planner", first.cursor);
    expect(lapsed.events).toMatchObject([
      { data: { id, onSilence: "wait" }, name: OWNER_REQUEST_LAPSED },
    ]);
    expect((await poll("planner", lapsed.cursor)).events).toEqual([]);
    expect((await poll("atlas", first.cursor)).events).toEqual([]);
    await expect(poll(undefined, first.cursor)).rejects.toThrow("paired agent");
  } finally {
    setSystemTime();
    rmSync(OWNER_REQUESTS, { force: true });
  }
});

test("his answer that sends a card's draft wakes its asker with the send's outcome", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  setSystemTime(start);
  try {
    const { id } = await submitOwnerRequest(
      "planner",
      {
        context: "A made-up reason to ask.",
        deadline: new Date(start.getTime() + 2 * HOUR).toISOString(),
        draft: {
          channel: "whatsapp",
          styleDigest: "none",
          text: "Friday works",
          to: "Kit",
        },
        onSilence: null,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "no", label: "Don't" },
        ],
        question: "Send Kit this?",
        title: "Confirm Friday",
      },
      start,
      () =>
        Promise.resolve({
          channel: "whatsapp",
          chat: "155@s.whatsapp.net",
          styleDigest: "none",
          text: "Friday works",
          to: "Kit",
        })
    );
    const first = await pollEvents(
      { arguments: {}, cursor: null, name: OWNER_REQUEST_ANSWERED },
      "planner",
      readerOf("planner")
    );
    await answerSubmittedRequest(id, ["send"], undefined, {
      deliver: () => Promise.resolve(["$event1"]),
      via: "connector",
    });
    setSystemTime(new Date(start.getTime() + 1000));
    const answered = await pollEvents(
      { arguments: {}, cursor: first.cursor, name: OWNER_REQUEST_ANSWERED },
      "planner",
      readerOf("planner")
    );
    expect(answered.events).toMatchObject([
      { data: { id, send: { eventId: "$event1" } } },
    ]);
  } finally {
    setSystemTime();
    rmSync(OWNER_REQUESTS, { force: true });
  }
});

test("a draft card withdrawn because he answered in its chat wakes its asker once, with why; its asker's own withdrawal makes no event", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  setSystemTime(start);
  const card = (
    asker: string,
    draft?: {
      channel: "whatsapp";
      styleDigest: string;
      text: string;
      to: string;
    }
  ) =>
    submitOwnerRequest(
      asker,
      {
        context: "A made-up reason to ask.",
        deadline: new Date(start.getTime() + 2 * HOUR).toISOString(),
        ...(draft ? { draft } : {}),
        onSilence: null,
        options: [
          {
            id: "send",
            label: "Send it",
            ...(draft ? { outgoing: true as const } : {}),
          },
          { id: "no", label: "Don't" },
        ],
        question: "Send Kit this?",
        title: "Confirm Friday",
      },
      start,
      () =>
        Promise.resolve({
          channel: "whatsapp",
          chat: "155@s.whatsapp.net",
          styleDigest: "none",
          text: "Friday works",
          to: "Kit",
        })
    );
  try {
    const { id } = await card("planner", {
      channel: "whatsapp",
      styleDigest: "none",
      text: "Friday works",
      to: "Kit",
    });
    const own = await card("atlas");
    await submitOwnerRequest(
      "atlas",
      { why: "not needed", withdraw: own.id },
      start
    );
    const poll = (agent: string, cursor: string | null) =>
      pollEvents(
        { arguments: {}, cursor, name: OWNER_REQUEST_WITHDRAWN },
        agent,
        readerOf(agent)
      );
    const first = await poll("planner", null);
    const atlas = await poll("atlas", null);
    const mine: SourceEvent = {
      at: new Date(start.getTime() + 60_000).toISOString(),
      chat: "155@s.whatsapp.net",
      fromMe: true,
      id: "whatsapp:m1",
      sender: "me",
      source: "whatsapp",
      text: "hello",
    };
    setSystemTime(new Date(start.getTime() + 2 * 60_000));
    await withdrawDraftsAnsweredInChat(undefined, (cards) =>
      cards.map(({ since }) => [mine].filter((e) => e.at > since.at))
    );
    setSystemTime(new Date(start.getTime() + 3 * 60_000));
    const withdrawn = await poll("planner", first.cursor);
    expect(withdrawn.events).toMatchObject([
      {
        data: { id, why: "he answered in the chat himself" },
        eventId: `${id}.withdrawn`,
        name: OWNER_REQUEST_WITHDRAWN,
      },
    ]);
    expect((await poll("planner", withdrawn.cursor)).events).toEqual([]);
    expect((await poll("atlas", atlas.cursor)).events).toEqual([]);
  } finally {
    setSystemTime();
    rmSync(OWNER_REQUESTS, { force: true });
  }
});

// Regression card-past-deadline: past its deadline a card stays his; a poll after his late Send hears the lapse first, as
// it stood at the deadline (no answer, no send), then his answer with its send.
test("card-past-deadline: a catch-up poll after his late Send hears the lapse at the deadline first, then the answer", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  const deadline = new Date(start.getTime() + HOUR).toISOString();
  setSystemTime(start);
  try {
    const { id } = await submitOwnerRequest(
      "planner",
      {
        context: "A made-up reason to ask.",
        deadline,
        draft: {
          channel: "whatsapp",
          styleDigest: "none",
          text: "Friday works",
          to: "Kit",
        },
        onSilence: "no",
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "no", label: "Don't" },
        ],
        question: "Send Kit this?",
        title: "Confirm Friday",
      },
      start,
      () =>
        Promise.resolve({
          channel: "whatsapp",
          chat: "155@s.whatsapp.net",
          styleDigest: "none",
          text: "Friday works",
          to: "Kit",
        })
    );
    const poll = (name: string, cursor: string | null) =>
      pollEvents(
        { arguments: {}, cursor, name },
        "planner",
        readerOf("planner")
      );
    const cursors = {
      answered: (await poll(OWNER_REQUEST_ANSWERED, null)).cursor,
      lapsed: (await poll(OWNER_REQUEST_LAPSED, null)).cursor,
    };
    setSystemTime(new Date(start.getTime() + 90 * 60_000));
    await answerSubmittedRequest(id, ["send"], undefined, {
      deliver: () => Promise.resolve(["$event1"]),
      via: "connector",
    });
    setSystemTime(new Date(start.getTime() + 2 * HOUR));
    expect(OWNER_REQUEST_EVENTS[0]).toBe(OWNER_REQUEST_LAPSED);
    const [lapse] = (await poll(OWNER_REQUEST_LAPSED, cursors.lapsed)).events;
    expect(lapse).toMatchObject({
      data: { at: deadline, id, onSilence: "no" },
    });
    expect(lapse?.data).not.toHaveProperty("answer");
    expect(lapse?.data).not.toHaveProperty("send");
    expect(
      (await poll(OWNER_REQUEST_ANSWERED, cursors.answered)).events
    ).toMatchObject([{ data: { id, send: { eventId: "$event1" } } }]);
  } finally {
    setSystemTime();
    rmSync(OWNER_REQUESTS, { force: true });
  }
});

test("card-past-deadline: his late Send that was not sent never tells the lapse again", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  setSystemTime(start);
  try {
    const { id } = await submitOwnerRequest(
      "planner",
      {
        context: "A made-up reason to ask.",
        deadline: new Date(start.getTime() + HOUR).toISOString(),
        draft: {
          channel: "whatsapp",
          styleDigest: "none",
          text: "Friday works",
          to: "Kit",
        },
        onSilence: "no",
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "no", label: "Don't" },
        ],
        question: "Send Kit this?",
        title: "Confirm Friday",
      },
      start,
      () =>
        Promise.resolve({
          channel: "whatsapp",
          chat: "155@s.whatsapp.net",
          styleDigest: "none",
          text: "Friday works",
          to: "Kit",
        })
    );
    const poll = (cursor: string | null) =>
      pollEvents(
        { arguments: {}, cursor, name: OWNER_REQUEST_LAPSED },
        "planner",
        readerOf("planner")
      );
    const first = await poll(null);
    setSystemTime(new Date(start.getTime() + 2 * HOUR));
    const lapsed = await poll(first.cursor);
    expect(lapsed.events).toMatchObject([{ data: { id } }]);
    setSystemTime(new Date(start.getTime() + 3 * HOUR));
    await answerSubmittedRequest(id, ["send"], undefined, {
      deliver: () => Promise.reject(notSent("the bridge is off")),
      via: "connector",
    }).catch(() => undefined);
    setSystemTime(new Date(start.getTime() + 4 * HOUR));
    expect((await poll(lapsed.cursor)).events).toEqual([]);
  } finally {
    setSystemTime();
    rmSync(OWNER_REQUESTS, { force: true });
  }
});
