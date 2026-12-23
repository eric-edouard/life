import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY, HOUR } from "../../core/clock";
import { LATER } from "../../memory/needs-owner/answer-owner-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { laterUntilOf } from "../../memory/owner-requests/defer-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { storedCardVersionNow } from "../../test-data/card-version";
import { readPendingOwnerRequests } from "../open-requests/open-requests";
import { answerWithResult, editDraftWithVersion } from "./answer-result";

// His hand edit on the same card (plan 2026-12-18-unified-draft, decision 1): an old phone keeps working, since the
// answer says `edited`, the same ref, its new version and an open card; and his edit ends a Later on it.

const NOW = new Date("2026-12-18T10:00:00.000Z");

const clean = () => {
  setSystemTime();
  rmSync(CORRECTIONS, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
};
beforeEach(() => {
  clean();
  setSystemTime(NOW);
});
afterEach(clean);

const askDraft = () =>
  submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0a0a",
      context: "A made-up reason to ask.",
      deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "See you at seven",
        to: "Climbing group",
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this to the group?",
      title: "Reply to the group",
    },
    NOW,
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat: "120363@g.us",
        styleDigest: "none",
        text: "See you at seven",
        to: "Climbing group",
      })
  );

test("hand-edit-in-place: his edit answers `edited` with the same ref, its new version and an open card, and ends his Later on it", async () => {
  const { id } = await askDraft();
  await answerWithResult(
    id,
    {
      options: [LATER],
      until: new Date(NOW.getTime() + 3 * HOUR).toISOString(),
    },
    {
      isHisPhone: true,
      reader: { clientId: "phone", kind: "app" as const },
      report: () => undefined,
    }
  );
  expect(laterUntilOf(id)).toBeDefined();
  const before = storedCardVersionNow(id);
  const result = await editDraftWithVersion(
    id,
    { bubbles: [{ i: 0, text: "See you at eight" }] },
    before
  );
  expect(result).toEqual({
    cardVersion: storedCardVersionNow(id),
    changed: { state: "open" },
    kind: "edited",
    ref: id,
  });
  expect(result.cardVersion).not.toBe(before);
  expect(readAll().get(id)?.draft?.text).toBe("See you at eight");
  expect(laterUntilOf(id)).toBeUndefined();
  // An answer naming the version from before his edit is refused.
  await expect(
    editDraftWithVersion(id, { bubbles: [{ i: 0, text: "Nine?" }] }, before)
  ).rejects.toThrow();
});

/** The open requests as a notification reads it: only the card of push `pushId`. */
const pushRead = async (pushId: string) => {
  const res = await readPendingOwnerRequests(1, { his: true, pushId });
  if ("unchanged" in res) {
    throw new Error("expected a full answer");
  }
  return res.requestsForOwner.map((c) => c.ref);
};

test("notified-after-hand-edit: a notification's read gives the card he edited by hand (same push id); once answered, none", async () => {
  const { id } = await askDraft();
  const all = await readPendingOwnerRequests(20, { his: true });
  if ("unchanged" in all) {
    throw new Error("expected a full answer");
  }
  const pushId = all.requestsForOwner.find((c) => c.ref === id)?.pushId ?? "";
  expect(pushId).not.toBe("");
  expect(await pushRead(pushId)).toEqual([id]);
  await editDraftWithVersion(
    id,
    { bubbles: [{ i: 0, text: "See you at eight" }] },
    storedCardVersionNow(id)
  );
  // His edit keeps the card's push id.
  expect(await pushRead(pushId)).toEqual([id]);
  // Answered: gone from the open requests, so an empty read.
  await answerWithResult(
    id,
    { cardVersion: storedCardVersionNow(id), options: ["skip"] },
    {
      isHisPhone: true,
      reader: { clientId: "phone", kind: "app" as const },
      report: () => undefined,
    }
  );
  expect(await pushRead(pushId)).toEqual([]);
});
