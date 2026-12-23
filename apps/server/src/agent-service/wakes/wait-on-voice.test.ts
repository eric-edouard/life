import { afterEach, expect, setSystemTime, test } from "bun:test";

import { z } from "zod";

import { queuedEvents } from "../../agent-service-reads/agent-service-read";
import { clock, HOUR, iso, MIN } from "../../core/clock";
import { voiceChannelOf } from "../../events/event-channels";
import {
  conversation,
  pageFixture,
  turnFixture,
} from "../../test-data/store-fixtures";
import { apply, Page } from "../../voice-server/voice-server-feed";
import { openStore } from "../../voice-server/voice-store";
import {
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { queue } from "../store/agent-service-writes";
import {
  advance,
  ahead,
  asgOf,
  on,
  setup,
} from "../test-support/test-agent-service";
import { pollChannels, readPeopleOnce } from "./agent-service-polls";
import { wakeDue } from "./wake-due";

// An agent's wait on the voice channel, over a made-up conversation.

const Heard = z.object({ until: z.string() });

afterEach(() => {
  setSystemTime();
});

/** An agent waiting on voice from now on, and what is queued for it once a made-up conversation is heard. */
async function waiting() {
  const s = setup();
  s.agentService.channels = [{ ...voiceChannelOf(s.dir), block: () => null }];
  const id = register(s.agentService, {
    brief: "Test brief: read what is said this morning",
    folder: s.dir,
    runtime: "fake",
  });
  await wakeDue(s.agentService);
  const from = clock().getTime();
  const at = (minutes: number) => iso(from + minutes * MIN);
  const set = await setAssignmentWakeConditions(
    s.agentService,
    on(s.agentService, id),
    {
      events: [{ after: at(0), channels: ["voice"] }],
      reason: "a conversation",
      until: ahead(2 * HOUR),
    }
  );
  expect(set).not.toHaveProperty("error");
  await s.end(id);
  advance(HOUR);
  const store = openStore(s.dir);
  const heard = async (until: number, closed: boolean) => {
    apply(
      store,
      Page.parse(
        pageFixture({
          conversations: [
            conversation("c1", { closed, endAt: at(until), startAt: at(5) }),
          ],
          turns: [turnFixture(0, at(5), null, null)],
        })
      )
    );
    advance(MIN);
    await pollChannels(s.agentService, readPeopleOnce());
    return queuedEvents(s.agentService.db, asgOf(s.agentService, id)).map(
      (e) => Heard.parse(JSON.parse(e.payload)).until
    );
  };
  return {
    assignment: asgOf(s.agentService, id),
    at,
    db: s.agentService.db,
    heard,
  };
}

test("a conversation wakes an agent once, and again each time its end moves", async () => {
  const { at, heard } = await waiting();
  expect(await heard(10, true)).toEqual([at(10)]);
  expect(await heard(10, true)).toEqual([at(10)]);
  expect(await heard(30, false)).toEqual([at(10)]);
  expect(await heard(30, true)).toEqual([at(10), at(30)]);
  expect(await heard(40, true)).toEqual([at(10), at(30), at(40)]);
});

test("one heard before ids held the end wakes nobody again", async () => {
  const { assignment, at, db, heard } = await waiting();
  const eventId = `job-1:0@${at(5)}`;
  queue(db, "conversation.recorded", [
    { assignment, eventId, payload: { until: at(10) } },
  ]);
  expect(await heard(10, true)).toEqual([at(10)]);
});
