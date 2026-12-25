import { afterEach, expect, test as it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RawRef } from "../../records/matter-event";
import { projectMatterLog } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { closeJunkedMatters } from "./close-junked-matters";
import { appendMatterEvent } from "./matter-writer";

// junked-mail-closes-matter (#2531): a matter raised by a mail Mail later moved to junk closes by code, `why` junked; one
// with a chat source too stays open; his reopen afterwards stays final. Made-up mail and people.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const SCAM: RawRef = {
  at: "2026-12-01T08:00:00.000Z",
  channel: "mail",
  ref: "msg:mail|mail:redeliver@parcel.test",
};
const QUOTE: RawRef = {
  at: "2026-12-01T08:10:00.000Z",
  channel: "mail",
  ref: "msg:mail|mail:quote@shop.test",
};
const CHAT: RawRef = {
  at: "2026-12-01T08:30:00.000Z",
  channel: "whatsapp",
  ref: "msg:whatsapp|c1",
};

function logWith(rests: Record<string, RawRef[]>) {
  const dir = mkdtempSync(join(tmpdir(), "life-close-junked-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  for (const [matterId, [primary, ...rest]] of Object.entries(rests)) {
    appendMatterEvent(
      {
        at: "2026-12-01T09:00:00.000Z",
        by: "code",
        // A junked mail closes only a matter judged optional (`isProtectedMatter`).
        followedFor: "none",
        goal: "Pay the redelivery fee",
        kind: "opened",
        matterId,
        origin: "inferred",
        people: [],
        primary,
        projects: [],
      } as Parameters<typeof appendMatterEvent>[0],
      { file }
    );
    if (rest.length > 0) {
      appendMatterEvent(
        {
          at: "2026-12-01T09:01:00.000Z",
          by: "code",
          kind: "step",
          matterId,
          owes: "owner",
          refs: rest,
          text: "Answer Ana",
        },
        { file }
      );
    }
  }
  return file;
}

const junk = (ids: string[]) =>
  new Set(ids.filter((id) => id === "mail:redeliver@parcel.test"));
const matters = (file: string) =>
  projectMatterLog(NO_DELETIONS, undefined, file).matters;

it("junked-mail-closes-matter: a matter resting only on mail moved to junk closes, why junked", async () => {
  const mixed = "matter_00000000a006";
  const gmailOnly = "matter_00000000a007";
  const gmailRef: RawRef = {
    ...SCAM,
    channel: "gmail",
    ref: "msg:gmail|gmail:t/redeliver@parcel.test",
  };
  const file = logWith({
    matter_00000000a001: [SCAM],
    matter_00000000a002: [SCAM, CHAT],
    [mixed]: [SCAM, gmailRef],
    [gmailOnly]: [gmailRef],
  });
  const run = () =>
    closeJunkedMatters(matters(file), junk, {
      at: "2026-12-03T05:00:00.000Z",
      d: NO_DELETIONS,
      file,
    });
  expect(await run()).toEqual(["matter_00000000a001"]);
  const [closed, open] = matters(file);
  expect(closed?.closed).toMatchObject({
    ending: "dropped",
    proof: "code",
    why: "junked",
  });
  expect(open?.lifecycle).toBe("open");
  expect(matters(file).find((m) => m.id === mixed)?.lifecycle).toBe("open");
  expect(matters(file).find((m) => m.id === gmailOnly)?.lifecycle).toBe("open");
  expect(await run()).toEqual([]);
  // When Gmail also reports its message in SPAM/TRASH, both gmail-only and mixed matters close (#2588).
  expect(
    await closeJunkedMatters(
      matters(file),
      async (ids) =>
        new Set(
          ids.filter(
            (id) =>
              id === "mail:redeliver@parcel.test" ||
              id === "gmail:t/redeliver@parcel.test"
          )
        ),
      {
        at: "2026-12-03T05:00:00.000Z",
        d: NO_DELETIONS,
        file,
      }
    )
  ).toEqual([mixed, gmailOnly]);
  expect(
    await closeJunkedMatters(matters(file), () => new Set(), {
      at: "2026-12-03T05:00:00.000Z",
      d: NO_DELETIONS,
      file,
    })
  ).toEqual([]);
});

it("junked-mail-closes-matter: his reopen stays final", async () => {
  const file = logWith({ matter_00000000a003: [SCAM] });
  const at = "2026-12-03T05:00:00.000Z";
  expect(
    await closeJunkedMatters(matters(file), junk, { at, d: NO_DELETIONS, file })
  ).toEqual(["matter_00000000a003"]);
  appendMatterEvent(
    {
      at: "2026-12-03T08:00:00.000Z",
      by: "owner",
      kind: "reopened",
      matterId: "matter_00000000a003",
      refs: [],
    },
    { file }
  );
  expect(matters(file)[0]?.lifecycle).toBe("open");
  expect(
    await closeJunkedMatters(matters(file), junk, {
      at: "2026-12-04T05:00:00.000Z",
      d: NO_DELETIONS,
      file,
    })
  ).toEqual([]);
  expect(matters(file)[0]?.lifecycle).toBe("open");
});

it("junked-mail-closes-matter: a later reading's source counts, and one mail still in the open requests keeps it open", async () => {
  const file = logWith({
    matter_00000000a004: [SCAM],
    matter_00000000a005: [SCAM, QUOTE],
  });
  appendMatterEvent(
    {
      at: "2026-12-02T09:00:00.000Z",
      by: "code",
      kind: "revised",
      matterId: "matter_00000000a004",
      refs: [CHAT],
      title: "Pay the redelivery fee",
    },
    { file }
  );
  expect(
    matters(file).find((m) => m.id === "matter_00000000a004")?.sources
  ).toContainEqual(CHAT);
  expect(
    await closeJunkedMatters(matters(file), junk, {
      at: "2026-12-03T05:00:00.000Z",
      d: NO_DELETIONS,
      file,
    })
  ).toEqual([]);
});

it("junked-mail-closes-matter: closes a matter resting on a Gmail message moved to spam or trash", async () => {
  const GMAIL_SCAM = {
    at: "2026-12-01T10:00:00.000Z",
    ref: "msg:gmail|gmail:th-scam/<scam@fake.test>",
  };
  const file = logWith({ matter_00000000a006: [GMAIL_SCAM] });
  const closed = await closeJunkedMatters(
    matters(file),
    (ids) =>
      new Set(ids.filter((id) => id === "gmail:th-scam/<scam@fake.test>")),
    { at: "2026-12-03T05:00:00.000Z", d: NO_DELETIONS, file }
  );
  expect(closed).toEqual(["matter_00000000a006"]);
  expect(matters(file)[0]?.lifecycle).toBe("closed");
});
