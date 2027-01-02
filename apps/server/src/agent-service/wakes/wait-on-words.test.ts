import { afterEach, expect, setSystemTime, test } from "bun:test";

import { z } from "zod";

import { clock, HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { FILES } from "../../memory/store/memory-paths";
import { FileEntry } from "../../records/file-entry";
import type { SourceEvent } from "../../records/source";
import {
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { DEFAULT_SETTLE_MS } from "../contracts/wake-rule";
import {
  advance,
  ahead,
  chatSource,
  on,
  setup,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { wakeDue } from "./wake-due";

// An agent's wait may test a message's words (`text_matches`): a wake by a sender nobody knows, handing no text.

afterEach(() => {
  setSystemTime();
});

const FILTER = { channels: ["whatsapp"], text_matches: "zort" };

/** An agent after its first turn, and `arrive`: texts from Test Stranger that reach the chat after the agent service's first poll. */
async function waitingOnWords() {
  const s = setup();
  const list: SourceEvent[] = [];
  s.agentService.sources = [chatSource(list)];
  const id = register(s.agentService, {
    brief: "Test brief: wait for an invitation",
    folder: s.dir,
    runtime: "fake",
  });
  await wakeDue(s.agentService);
  const set = await setAssignmentWakeConditions(
    s.agentService,
    on(s.agentService, id),
    {
      events: [FILTER],
      reason: "an invitation",
      until: ahead(HOUR),
    }
  );
  await s.end(id);
  await pollMessages(s.agentService, readPeopleOnce());
  const arrive = async (...texts: (string | SourceEvent["files"])[]) => {
    advance(MIN);
    for (const said of texts) {
      const text = typeof said === "string" ? said : "";
      const files = typeof said === "string" ? undefined : said;
      list.push({
        ...(files ? { files } : {}),
        at: clock().toISOString(),
        chat: "Test Stranger",
        fromMe: false,
        id: `whatsapp:w${list.length + 1}`,
        sender: "Test Stranger",
        source: "whatsapp",
        text,
      });
    }
    advance(10 * MIN);
    await pollMessages(s.agentService, readPeopleOnce());
    advance(DEFAULT_SETTLE_MS);
    await wakeDue(s.agentService);
  };
  return { ...s, arrive, id, set };
}

test("a wait on words is woken by an unknown sender's matching message, any case, and hands no text", async () => {
  const { arrive, agentService, id, set, turns } = await waitingOnWords();
  expect(set).not.toHaveProperty("error");
  await arrive("lunch?", "Welcome to ZORT");
  expect(turns(id).at(-1)).toEqual({ cause: "event", outcome: null });
  const queued = agentService.db
    .query<{ event_id: string; payload: string }, []>(
      "select event_id, payload from event"
    )
    .all();
  expect(queued.map((r) => r.event_id)).toEqual(["whatsapp:w2"]);
  // Facts only: the payload's keys are a message's facts, with no text under any name.
  expect(
    Object.keys(
      z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(queued[0]?.payload ?? "{}"))
    ).sort()
  ).toEqual([
    "at",
    "chat",

    "id",
    "person",
    "source",
  ]);
});

test("a voice note's words wake a wait on words, as every reader sees them", async () => {
  const { arrive, agentService } = await waitingOnWords();
  const ref = "whatsapp:voice-test";
  appendJsonl(FILES, FileEntry, [
    {
      hash: "0123456789abcdef",
      ref,
      schemaVersion: 1,
      text: "the Zort invoice",
    },
  ]);
  await arrive([
    { mime: "audio/ogg", name: "PTT.opus", path: "/nowhere/PTT.opus", ref },
  ]);
  const queued = agentService.db
    .query<{ event_id: string }, []>("select event_id from event")
    .all();
  expect(queued.map((r) => r.event_id)).toEqual(["whatsapp:w1"]);
});

test("a wait refuses a pattern that does not compile or is over 200 characters", async () => {
  const { agentService, id } = await waitingOnWords();
  const refused = ["(", "a".repeat(201)].map((text_matches) =>
    setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [{ text_matches }],
      reason: "r",
      until: ahead(HOUR),
    })
  );
  for (const r of await Promise.all(refused)) {
    expect(r).toHaveProperty("error");
  }
});
