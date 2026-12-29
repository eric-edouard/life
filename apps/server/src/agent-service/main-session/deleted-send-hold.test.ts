import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY, iso, MIN } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import * as openRequests from "../../host/open-requests/open-requests";
import {
  sendCardOnHisAsk,
  withAskedOutcomeOf,
} from "../../host/owner-requests/send-on-his-ask";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { DELETED_HELD } from "../../memory/owner-requests/send-outcome";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { storedCardVersionNow } from "../../test-data/card-version";
import {
  advance,
  seeding,
  seedOwnerTurn,
  setup,
} from "../test-support/test-agent-service";
import { sendHoldOf } from "./main-session-turn-state";

// Send on his ask, in a turn that began before he deleted something (his ruling of 29 Dec 2026): held, never refused.
// Made-up people and chats.

const SAID = "tell Kit I'm on my way, send it";
const TEXT = "On my way, 10 minutes";
const sends = spyOn(draftSend, "sendDraft");
const readOpen = openRequests.readOpenRequestForOwner;
const open = spyOn(openRequests, "readOpenRequestForOwner");

const clean = () => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
};
beforeEach(() => {
  clean();
  sends.mockClear();
  sends.mockResolvedValue(["$ev1"]);
  open.mockImplementation(async (ref) => ({
    ...(await readOpen(ref)),
    cardVersion: storedCardVersionNow(ref),
  }));
});
afterEach(() => {
  clean();
  sends.mockReset();
  open.mockReset();
});

const deletes = () =>
  recordCorrection({
    at: clock().toISOString(),
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: ["obs_0000000000a1"],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  });
/** A running main turn of his words, and what holds its send now. */
const mainTurn = () => {
  const { agentService } = setup();
  const turn = seedOwnerTurn(agentService, SAID);
  seeding(agentService.db).run(
    "insert into turn (id, agent_id, assignment_id, cause, started_at) values (?, 'agt_main', 'asg_main', 'main_ask', ?)",
    [turn, iso(clock().getTime())]
  );
  return sendHoldOf(agentService, turn, SAID);
};
const card = () => {
  const draft = { channel: "whatsapp" as const, text: TEXT, to: "Kit" };
  return submitOwnerRequest(
    OWNER_ASKER,
    {
      context: "He asked to tell Kit he is on his way.",
      deadline: iso(clock().getTime() + DAY),
      draft,
      onSilence: "wait",
      options: [
        { id: "send", label: "Send", outgoing: true as const },
        { id: "wait", label: "Don't send" },
      ],
      question: "Send this to Kit?",
      title: "Tell Kit",
    },
    clock(),
    () => Promise.resolve({ ...draft, chat: "155@s.whatsapp.net" })
  );
};
const sendNow = (id: string, heldNow: () => string | undefined) =>
  sendCardOnHisAsk(
    { id },
    {
      heldNow,
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    },
    () =>
      Promise.resolve({
        isGuess: () => false,
        resolve: () => "person:kit_moreau",
      })
  );
const standsOpen = (id: string) => {
  const d = agentQuestionsNow().find((c) => c.id === id);
  expect(d?.state).toBe("open");
  expect(d?.draft?.text).toBe(TEXT);
};

test("a deletion before the turn began holds nothing: it is sent once", async () => {
  setup();
  advance(-MIN);
  await deletes();
  // Its clock starts a minute after the deletion.
  const heldNow = mainTurn();
  const { id } = await card();
  expect((await sendNow(id, heldNow)).answered).toBe(true);
  expect(sends).toHaveBeenCalledTimes(1);
});

test("a deletion during the turn holds it: nothing sent, the card open with its exact words for his Send", async () => {
  const heldNow = mainTurn();
  advance(MIN);
  await deletes();
  const { id } = await card();
  const r = await sendNow(id, heldNow);
  expect(r).toMatchObject({ answered: false });
  expect("why" in r && r.why).toContain(DELETED_HELD);
  expect(sends).not.toHaveBeenCalled();
  standsOpen(id);
});

test("one landing after the ask was let through, before the message is handed over, holds it too", async () => {
  const heldNow = mainTurn();
  const { id } = await card();
  let asked = 0;
  await sendNow(id, () => {
    asked += 1;
    return asked === 1 ? heldNow() : DELETED_HELD;
  });
  expect(asked).toBe(2);
  expect(sends).not.toHaveBeenCalled();
  standsOpen(id);
  expect(readAll().get(id)?.notSent?.error).toBe(`not sent: ${DELETED_HELD}`);
  // Asked again by a newer ask of his, it may go.
  expect(
    await withAskedOutcomeOf({ id, isAlreadyAsked: true as const }, true)
  ).toMatchObject({ isSendable: true });
});

test("one after `send-started` comes too late: the message goes", async () => {
  const heldNow = mainTurn();
  const { id } = await card();
  sends.mockImplementation(async () => {
    advance(MIN);
    await deletes();
    return ["$ev1"];
  });
  expect((await sendNow(id, heldNow)).answered).toBe(true);
  expect(heldNow()).toBe(DELETED_HELD);
  expect(readAll().get(id)?.send).toMatchObject({ kind: "sent" });
});
