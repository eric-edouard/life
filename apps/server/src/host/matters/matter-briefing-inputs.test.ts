import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DAY } from "../../core/clock";
import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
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

test("excludes hidden people and hidden chat steps from matter briefing inputs", async () => {
  const marksPath = join(LIFE_STATE_DIR, "chat-marks.json");
  const prevMarks = existsSync(marksPath)
    ? readFileSync(marksPath, "utf-8")
    : null;
  try {
    seedMatterEvents([
      {
        at: at(3),
        body: "Coordinating move.",
        goal: "The piano is in the new flat",
        id: PIANO,
        steps: [
          { ref: "chat:whatsapp|secret_chat", text: "Private chat step" },
          { ref: "msg:whatsapp|p2", text: "Book the van" },
        ],
        title: "Move Rowan's piano",
      },
    ]);
    writeJson(marksPath, {
      changed: [],
      chats: { "chat:whatsapp|secret_chat": { hiddenInLife: true } },
      filters: [],
      people: { "person:rowan": { hiddenInLife: true } },
      seq: 1,
      sources: {},
    });

    const book = await readMatterBook(await readPeople(), dayNow());
    const view = book.find((m) => m.id === PIANO);
    if (!view) {
      throw new Error("the made-up matter is missing");
    }
    const input = matterBriefingInputOf(
      {
        ...view,
        steps: [
          ...view.steps,
          {
            at: at(2),
            day: "2026-12-22",
            kind: "to_do",
            quote: "",
            ref: "chat:whatsapp|secret_chat",
            text: "Private chat step",
          },
          {
            at: at(1),
            day: "2026-12-23",
            kind: "to_do",
            quote: "",
            ref: "msg:whatsapp|p2",
            text: "Book the van",
          },
        ],
        with: ["person:rowan", "person:sam"],
      },
      [],
      {
        partyOf: (ref) => ({
          kind: "person",
          name: ref === "person:rowan" ? "Rowan Example" : "Sam Example",
          picture: { id: "face" },
          ref,
        }),
      }
    );
    expect(input?.told.people).toEqual([
      { line: null, name: "Sam Example", ref: "person:sam" },
    ]);
    expect(input?.told.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ref: "msg:whatsapp|p2" }),
      ])
    );
    expect(JSON.stringify(input?.told.steps)).not.toContain(
      "chat:whatsapp|secret_chat"
    );
    expect(input?.told.allowedRefs).not.toContain("life:person:rowan");
    expect(input?.told.allowedRefs).not.toContain(
      "life:chat:whatsapp|secret_chat"
    );

    // Pre-cached briefing is suppressed immediately on read when a hidden subject is added.
    if (prevMarks === null) {
      rmSync(marksPath, { force: true });
    } else {
      writeFileSync(marksPath, prevMarks);
    }
    await write();
    expect((await read()).matterBriefing?.headline).toBe(
      "One call, then the piano can move."
    );
    writeJson(marksPath, {
      changed: [],
      chats: { "chat:whatsapp|secret_chat": { hiddenInLife: true } },
      filters: [],
      people: { "person:rowan": { hiddenInLife: true } },
      seq: 2,
      sources: {},
    });
    expect((await read()).matterBriefing).toBeUndefined();
  } finally {
    if (prevMarks === null) {
      rmSync(marksPath, { force: true });
    } else {
      writeFileSync(marksPath, prevMarks);
    }
  }
});
