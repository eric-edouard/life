import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DAY } from "../../core/clock";
import { readMatterBook } from "../../memory/matters/matters";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { MATTER_BRIEFINGS_DIR } from "../../memory/pages/matter-briefing-pass";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { dayNow } from "../../memory/time/zone-store";
import * as models from "../../models/llm";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { seedMatterEvents } from "../../test-data/test-matters";
import { buildServer } from "../http/mcp";
import {
  matterBriefingInputOf,
  writeMatterBriefingsNow,
} from "./matter-briefing-inputs";

// What a matter's page opens with, from the stored matter and its open requests to his phone's read, over a made-up
// move and a stubbed model.

const PIANO = "matter_0000000000f1";
const at = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * DAY).toISOString();
const Read = z.object({
  matterBriefing: z
    .object({ headline: z.string().optional(), parts: z.array(z.unknown()) })
    .optional(),
  requestsForOwner: z.array(z.object({ ref: z.string(), title: z.string() })),
});
const Answer = z.object({
  result: z.object({ content: z.array(z.object({ text: z.string() })) }),
});
/** The matter as his phone reads it, or a registered agent (`isHis` false), on the connector or `app`. */
const read = async (isHis = true, app?: Parameters<typeof rpc>[4]) => {
  const answer = await rpc(
    await token(isHis ? { agent: undefined, client_id: "phone" } : {}),
    "tools/call",
    { arguments: { id: PIANO }, name: "read_matter" },
    {},
    app
  );
  const text = Answer.parse(answer.json).result.content[0]?.text ?? "";
  return Read.parse(JSON.parse(text));
};
const askHim = async (title: string) => {
  const { id } = await submitOwnerRequest(
    "planner",
    {
      context: "Their online form is full.",
      deadline: at(-3),
      onSilence: "wait",
      options: [
        { id: "called", label: "I called" },
        { id: "wait", label: "Wait" },
      ],
      question: `${title}?`,
      recommended: "called",
      subject: PIANO,
      title,
    },
    new Date(at(0.1))
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" });
  return id;
};
const write = () =>
  writeMatterBriefingsNow({ mayAsk: () => Promise.resolve(true) });

let ask = spyOn(models, "askOnce");
beforeEach(() => {
  seedMatterEvents([
    {
      at: at(3),
      body: "The lift is held.",
      goal: "The piano is in the new flat",
      id: PIANO,
      steps: [
        { ref: "msg:whatsapp|p1", text: "Book the lift" },
        { ref: "msg:whatsapp|p2", text: "Book the van" },
      ],
      title: "Move Rowan's piano",
    },
  ]);
  ask = spyOn(models, "askOnce").mockResolvedValue({
    headline: "One call, then the piano can move.",
    parts: [{ date: null, text: "It is held.", title: "Lift booking" }],
    visual: null,
  });
});
afterEach(() => {
  ask.mockRestore();
  for (const file of [MATTER_BRIEFINGS_DIR, MATTER_LOG, OWNER_REQUESTS]) {
    rmSync(file, { force: true, recursive: true });
  }
});

test("his read carries the briefing; a request asked since drops its sentence, shows itself, and is told to the next one", async () => {
  expect((await read()).matterBriefing).toBeUndefined();
  await askHim("Call the movers");
  await write();
  expect(JSON.stringify(ask.mock.calls[0]?.[0].input)).toContain(
    "Call the movers"
  );
  const first = await read();
  expect(first.matterBriefing?.headline).toBe(
    "One call, then the piano can move."
  );
  expect((await read(false)).matterBriefing).toBeUndefined();
  // Nor the reads door, whose caller names no agent here: no read there is his.
  const reads = createMcpHandler(() => buildServer("reads").mcp);
  expect(
    (await read(true, { request: (r) => reads.fetch(r) })).matterBriefing
  ).toBeUndefined();
  expect(first.requestsForOwner.map((r) => r.title)).toEqual([
    "Call the movers",
  ]);

  await askHim("Pick the van");
  const second = await read();
  expect(second.matterBriefing).toEqual({
    parts: [{ date: null, text: "It is held.", title: "Lift booking" }],
  });
  expect(second.requestsForOwner).toHaveLength(2);
  await write();
  expect(ask).toHaveBeenCalledTimes(2);
  expect((await read()).matterBriefing?.headline).toBeDefined();
});

test("it is told who each person is to him, not only a ref", async () => {
  const book = await readMatterBook(await readPeople(), dayNow());
  const view = book.find((m) => m.id === PIANO);
  if (!view) {
    throw new Error("the made-up matter is missing");
  }
  const input = matterBriefingInputOf({ ...view, with: ["person:rowan"] }, [], {
    partyOf: (ref) => ({
      kind: "person",
      line: "father; lives in Nice",
      name: "Rowan Example",
      picture: { id: "face" },
      ref,
    }),
  });
  expect(input?.told.people).toEqual([
    {
      line: "father; lives in Nice",
      name: "Rowan Example",
      ref: "person:rowan",
    },
  ]);
});
