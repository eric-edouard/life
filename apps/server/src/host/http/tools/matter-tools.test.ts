import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { rmSync } from "node:fs";

import { z } from "zod";

import { DAY } from "../../../core/clock";
import { appendJsonl } from "../../../core/jsonl";
import { setSettings } from "../../../core/settings";
import { recordCorrection } from "../../../memory/corrections/record-corrections";
import * as rule from "../../../memory/lookups/draft-shown";
import * as matters from "../../../memory/matters/matters";
import { oneMatter } from "../../../memory/needs-owner/matter-list";
import { submitOwnerRequest } from "../../../memory/needs-owner/submit-owner-request";
import { recordDelivered } from "../../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../../memory/owner-requests/submitted-request-events";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
} from "../../../memory/store/memory-paths";
import { LedgerEntry } from "../../../records/ledger-entry";
import { rpc, token } from "../../../test-data/connector/mcp-test-harness";
import { action } from "../../../test-data/record-fixtures";
import { seedMatterEvents } from "../../../test-data/test-matters";
import * as speakers from "../../../voice-server/voice-server-speakers";
import { readAgentsOnMatter } from "../../agents/registered-agents";
import { matterRowsNowOf } from "../../matters/matter-rows";
import { readMatterTalk } from "../../matters/matter-talk-read";
import {
  matterRequestsForOwnerOf,
  readOpenRequests,
  readPendingOwnerRequests,
} from "../../open-requests/open-requests";
import { readMatterSpending } from "../../status/spending-read";

// `read_matter` reads one matter's own lines and the requests without the voice server (2026-12-17, Ask Life read
// latency): what it answers is what the whole book and every open request give. Made-up matters throughout.

const DRAFTED = "matter_0000000000d1";
const CLOSING = "matter_0000000000d2";
const MERGED = "matter_0000000000d3";
const LONG = "matter_0000000000d4";
const HUGE = "matter_0000000000d5";
const SHARED = "entry_0000000000d1";
const at = (daysAgo: number): string =>
  new Date(Date.now() - daysAgo * DAY).toISOString();

const seedDraftCard = async (): Promise<void> => {
  const draft = {
    channel: "whatsapp",
    text: "Can you come Friday?",
    to: "Kit",
  };
  const { id } = await submitOwnerRequest(
    "planner",
    {
      context: "A made-up reason to ask.",
      deadline: at(-2),
      draft,
      onSilence: "wait",
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Send Kit the message?",
      recommended: "send",
      subject: DRAFTED,
      title: "Ask Kit for Friday",
    },
    new Date(at(0.1)),
    () =>
      Promise.resolve({
        ...draft,
        chat: "33600000001@s.whatsapp.net",
        to: "Kit Moreau",
      })
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" });
};

beforeAll(async () => {
  // A to-do item both open matters hold: its id opens the one with fewer steps.
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Pay both" },
      at: at(3),
      id: SHARED,
      target: "reminder:901",
    }),
  ]);
  const step = (ref: string, text: string): { ref: string; text: string } => ({
    ref,
    text,
  });
  seedMatterEvents([
    {
      at: at(3),
      goal: "The boiler is mended",
      id: DRAFTED,
      steps: [
        step("msg:whatsapp|d1", "Call the plumber"),
        step(SHARED, "Pay both"),
      ],
      title: "Mend the boiler",
    },
    {
      at: at(3),
      closingRefs: [{ at: at(1), ref: "msg:whatsapp|d2-end" }],
      goal: "The lease is signed",
      id: CLOSING,
      steps: [step("msg:whatsapp|d2", "Sign the lease")],
      title: "Sign the lease",
    },
    { at: at(3), id: MERGED, mergedInto: DRAFTED, title: "The old boiler" },
    {
      at: at(3),
      goal: "The flat is let",
      id: LONG,
      steps: [
        step("msg:whatsapp|d4", "List the flat"),
        step("msg:whatsapp|d5", "Show the flat"),
        step(SHARED, "Pay both"),
      ],
      title: "Let the flat",
    },
  ]);
  await seedDraftCard();
});

afterAll(() => {
  for (const file of [CORRECTIONS, LEDGER, MATTER_LOG, OWNER_REQUESTS]) {
    rmSync(file, { force: true });
  }
});

const Party = z.object({ name: z.string(), ref: z.string() });
const WholeRead = z.looseObject({
  history: z.array(
    z.looseObject({ kind: z.string(), ref: z.string().optional() })
  ),
  people: z.record(z.string(), z.array(z.looseObject(Party.shape))).optional(),
  steps: z.array(z.looseObject({ ref: z.string() })),
});
type WholeRead = z.infer<typeof WholeRead>;

/** What an agent is spared: a step told in `steps` and the body told in `document` come once, people by name; its lists come newest first. */
const asAgentReads = (whole: WholeRead) => {
  const {
    body: _body,
    icon: _icon,
    newestOpenStep: _newest,
    situation: _situation,
    ...rest
  } = whole;
  return {
    ...rest,
    history: whole.history.filter((h) => h.kind !== "step").toReversed(),
    ...(Array.isArray(whole.told) && { told: whole.told.toReversed() }),
    steps: whole.steps.toReversed(),
    ...(whole.people && {
      people: z.record(z.string(), z.array(Party)).parse(whole.people),
    }),
  };
};

/** `read_matter` as it read before: the matter from the whole book, its requests from every open request. */
const wholeReadOf = async (id: string, isHis: boolean): Promise<WholeRead> => {
  const matter = await oneMatter([id], {
    agentsOf: readAgentsOnMatter,
    spendingOf: readMatterSpending,
  });
  if (!matter) {
    throw new Error(`No matter ${id} in the whole book`);
  }
  const open = await readOpenRequests();
  return WholeRead.parse(
    JSON.parse(
      JSON.stringify({
        ...matterRowsNowOf([matter], open)[0],
        ...readMatterTalk(matter.id),
        requestsForOwner: matterRequestsForOwnerOf(open, matter.id, isHis),
        spending: matter.spending,
      })
    )
  );
};

const ToolReply = z.object({
  result: z.object({
    content: z.tuple([z.object({ text: z.string() })]),
    isError: z.boolean().optional(),
  }),
});

const read = async (
  id: string,
  isHis = true,
  page: { cursor?: string; limit?: number } = {}
): Promise<{ isError: boolean; text: string }> => {
  const raw: unknown = (
    await rpc(
      await token(isHis ? { agent: undefined, client_id: "phone" } : {}),
      "tools/call",
      { arguments: { id, ...page }, name: "read_matter" }
    )
  ).json;
  const { result } = ToolReply.parse(raw);
  return {
    isError: Boolean(result.isError),
    text: result.content[0].text,
  };
};

const MatterRequestsView = z.object({
  requestsForOwner: z.array(
    z.object({ laterUntil: z.string().optional(), ref: z.string() }).loose()
  ),
});

describe("read_matter", () => {
  it("read-matter-scoped-parity: answers what the whole book and open requests give, to him and to an agent, by a matter's id or a step's", async () => {
    // What the matter view leaves out, so the comparison below can tell: the draft's chat as its network shows it.
    const draftedWhole = await wholeReadOf(DRAFTED, true);
    const draftedCards =
      MatterRequestsView.parse(draftedWhole).requestsForOwner;
    expect(
      draftedCards.find((entry) => entry.head !== undefined)
    ).toMatchObject({
      head: { name: "Kit Moreau", network: "WhatsApp" },
      networkIdentity: { shownName: "Kit Moreau" },
    });
    expect(await wholeReadOf(SHARED, true)).toMatchObject({ id: DRAFTED });
    for (const id of [DRAFTED, CLOSING, LONG, SHARED]) {
      for (const isHis of [true, false]) {
        const answer = await read(id, isHis);
        expect(answer.isError, answer.text).toBe(false);
        const whole = await wholeReadOf(id, isHis);
        expect(JSON.parse(answer.text), `${id} his:${isHis}`).toEqual(
          isHis ? whole : asAgentReads(whole)
        );
      }
    }
  });

  it("read-matter-hidden-step: a step from a source he hid is in neither its steps nor its history, for him or an agent", async () => {
    setSettings({ memory: { hiddenSources: ["whatsapp"] } });
    try {
      for (const isHis of [true, false]) {
        const shown = WholeRead.parse(
          JSON.parse((await read(LONG, isHis)).text)
        );
        const { history, steps } = shown;
        expect(JSON.stringify({ history, steps })).not.toContain(
          "List the flat"
        );
        expect(steps.map((s) => s.ref)).toContain(SHARED);
      }
    } finally {
      setSettings({ memory: null });
    }
  });

  // 28 Dec 2026: a read over an agent's budget kept a Matter's oldest steps and dropped where it stands now.
  it("read-matter-newest-first: an agent's cut keeps the newest step, and `next` reaches every older one", async () => {
    const lines = Array.from({ length: 200 }, (_, i) =>
      action({
        after: { list: "Home", title: `Slate ${i} ${"x".repeat(150)}` },
        at: new Date(Date.parse(at(3)) + i * 1000).toISOString(),
        id: `entry_${(0xd5_00 + i).toString(16).padStart(12, "0")}`,
        target: `reminder:${2000 + i}`,
      })
    );
    appendJsonl(LEDGER, LedgerEntry, lines);
    seedMatterEvents([
      {
        at: at(3),
        goal: "The roof is mended",
        id: HUGE,
        steps: lines.map((l) => ({
          ref: l.id,
          text: `Slate ${l.target} ${"y".repeat(145)}`,
        })),
        title: "Mend the roof",
      },
    ]);
    const his = WholeRead.parse(JSON.parse((await read(HUGE)).text));
    const all = his.steps.map((s) => s.ref);
    expect(all).toHaveLength(200);
    // Agent default returns only the newest 5 steps with next + stepsTotal + moreSteps; owner app gets all 200.
    const firstAgent = WholeRead.extend({
      moreSteps: z.string().optional(),
      next: z.string().optional(),
      stepsTotal: z.number().optional(),
    }).parse(JSON.parse((await read(HUGE, false)).text));
    expect(firstAgent.steps).toHaveLength(5);
    expect(firstAgent.stepsTotal).toBe(200);
    expect(firstAgent.next).toBe("5");
    expect(firstAgent.moreSteps).toContain(`fetch("${HUGE}/thread")`);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const answer = await read(HUGE, false, {
        ...(cursor === undefined ? {} : { cursor }),
        limit: 100,
      });
      expect(answer.text.length).toBeLessThanOrEqual(30_000);
      const shown = WholeRead.extend({ next: z.string().optional() }).parse(
        JSON.parse(answer.text)
      );
      seen.push(...shown.steps.map((s) => s.ref));
      cursor = shown.next;
    } while (cursor !== undefined && seen.length <= 200);
    expect(seen).toEqual(all.toReversed());
  });

  it("read-matter-without-voice: a matter found, unknown or merged never reads the whole book nor waits for the naming queue", async () => {
    const queue = spyOn(speakers, "readNamingQueue").mockReturnValue(
      Promise.withResolvers<never>().promise
    );
    const book = spyOn(matters, "readMatterBook");
    try {
      expect((await read(DRAFTED)).isError).toBe(false);
      for (const id of [MERGED, "matter_0000000000ff", "obs_0000000000ff"]) {
        const missing = await read(id);
        expect(missing.isError).toBe(true);
        expect(missing.text).toContain(`No matter ${id}.`);
      }
      expect(queue).not.toHaveBeenCalled();
      expect(book).not.toHaveBeenCalled();
    } finally {
      queue.mockRestore();
      book.mockRestore();
    }
  });

  it("read-matter-keeps-later: a card he put off stays on its matter, saying when it comes back", async () => {
    const card = (await readOpenRequests()).find(
      (c) => c.group === "agent question" && c.matter?.id === DRAFTED
    );
    const until = at(-1);
    await recordCorrection({ kind: "deferred", ref: card?.ref, until });
    const shown = MatterRequestsView.parse(
      JSON.parse((await read(DRAFTED)).text)
    );
    expect(
      shown.requestsForOwner.find((entry) => entry.ref === card?.ref)
    ).toMatchObject({ laterUntil: until, ref: card?.ref });
  });

  it("read-matter-on-the-rule: read_matter and read_pending_owner_requests show a card only as the one rule says (`readMatter`, `openRequests`)", async () => {
    const ref =
      (await readOpenRequests()).find(
        (c) => c.group === "agent question" && c.matter?.id === DRAFTED
      )?.ref ?? "no card";
    const refsOnMatter = async () => {
      const shown = MatterRequestsView.parse(
        JSON.parse((await read(DRAFTED)).text)
      );
      return shown.requestsForOwner.map((c) => c.ref);
    };
    const pendingRefs = async () => {
      const page = await readPendingOwnerRequests(50);
      return "requestsForOwner" in page
        ? page.requestsForOwner.map((c) => c.ref)
        : [];
    };
    expect(await refsOnMatter()).toContain(ref);
    expect(await pendingRefs()).toContain(ref);
    // The rule hides it from one reader at a time: each read follows its own.
    const real = rule.readDraftShown;
    const hiding = (hidden: "openRequests" | "readMatter") =>
      spyOn(rule, "readDraftShown").mockImplementation((reader, now) => {
        const isShown = real(reader, now);
        return (d) => reader !== hidden && isShown(d);
      });
    const matterHides = hiding("readMatter");
    try {
      expect(await refsOnMatter()).not.toContain(ref);
      expect(await pendingRefs()).toContain(ref);
    } finally {
      matterHides.mockRestore();
    }
    const openRequestsHide = hiding("openRequests");
    try {
      expect(await pendingRefs()).not.toContain(ref);
    } finally {
      openRequestsHide.mockRestore();
    }
  });
});
