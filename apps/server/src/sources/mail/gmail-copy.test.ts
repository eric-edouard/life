import { describe, expect, it, setSystemTime } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { GogRunner } from "../../core/gog";
import { fakeGog, got, ME, T0 } from "../../test-data/gmail-fake";
import { readGmail } from "./gmail-archive";
import { gmailCopier, readSkippedGmailCopy } from "./gmail-copy";

const EPOCH = new Date(0);
const MS_PER_S = 1000;
const NEXT_PASS_S = 120;

const at = (seconds: number): void => {
  setSystemTime(new Date(T0 + seconds * MS_PER_S));
};

const emptyHeaderSetup = (): ReturnType<typeof fakeGog> => {
  const g = fakeGog();
  g.live.set(ME, ["empty-hdr"]);
  const base = got("empty-hdr", {
    headers: { from: "ana@example.com", subject: "Empty header test", to: ME },
  });
  const payloadHeaders: { name: string; value?: unknown }[] = [
    ...base.message.payload.headers,
    { name: "X-Empty-Header" },
  ];
  g.messages.set("empty-hdr", {
    ...base,
    message: {
      ...base.message,
      payload: { ...base.message.payload, headers: payloadHeaders },
    },
  });
  return g;
};

const runEmptyHeaderPasses = async (
  archive: string
): Promise<{
  archivedSubjects: (string | undefined)[];
  firstPass: number;
  getsDelta: number;
  secondPass: number;
}> => {
  const g = emptyHeaderSetup();
  const accounts: string[] = [ME];
  const copy = gmailCopier({
    accounts: (): string[] => accounts,
    archive,
    run: g.run,
  });
  at(0);
  const firstPass = await copy();
  const getsAfterFirst = g.gets().length;
  at(NEXT_PASS_S);
  const secondPass = await copy();
  return {
    archivedSubjects: readGmail(EPOCH, undefined, { archive }).map(
      (e: { chatName?: string }): string | undefined => e.chatName
    ),
    firstPass,
    getsDelta: g.gets().length - getsAfterFirst,
    secondPass,
  };
};

// Regression case: gmail-empty-header-value
describe("gmail-empty-header-value", () => {
  it("a Gmail message whose payload header omits value archives cleanly without looping on ZodError", async (): Promise<void> => {
    const archive = await mkdtemp(join(tmpdir(), "gmail-copy-"));
    try {
      expect(await runEmptyHeaderPasses(archive)).toStrictEqual({
        archivedSubjects: ["Empty header test"],
        firstPass: 1,
        getsDelta: 0,
        secondPass: 0,
      });
    } finally {
      setSystemTime();
      await rm(archive, { force: true, recursive: true });
    }
  });
});

const ONE_ACCOUNT: string[] = [ME];

const runUndatedPasses = async (
  archive: string
): Promise<{ firstGets: number; secondGetsDelta: number }> => {
  const g = fakeGog();
  g.live.set(ME, ["undated-1"]);
  g.messages.set("undated-1", {
    body: "No timestamp",
    headers: { from: "ana@example.com", subject: "Undated", to: ME },
    message: { id: "undated-1", payload: { headers: [] }, threadId: "t-u1" },
  });
  const copy = gmailCopier({
    accounts: (): string[] => ONE_ACCOUNT,
    archive,
    run: g.run,
  });
  at(0);
  await copy();
  const firstGets = g.gets().length;
  at(NEXT_PASS_S);
  await copy();
  return { firstGets, secondGetsDelta: g.gets().length - firstGets };
};

// Regression case: gmail-undated-message-cached
describe("gmail-undated-message-cached", () => {
  it("does not re-fetch an undated message on every pass", async (): Promise<void> => {
    const archive = await mkdtemp(join(tmpdir(), "gmail-copy-undated-"));
    try {
      expect(await runUndatedPasses(archive)).toStrictEqual({
        firstGets: 1,
        secondGetsDelta: 0,
      });
    } finally {
      setSystemTime();
      await rm(archive, { force: true, recursive: true });
    }
  });
});

const DAY_MS = 24 * 3600 * MS_PER_S;
const AFTER = /^after:(\d+)/;
const NEWER = /^newer_than:(\d+)d/;

/** A gog whose searches honour the query's date: only mail Gmail would answer with. */
const datedGog = (
  mail: Map<string, number>
): { g: ReturnType<typeof fakeGog>; run: GogRunner } => {
  const g = fakeGog();
  const plain: GogRunner = g.run;
  const dated: GogRunner = (cmd, options) => {
    const query = cmd[4] ?? "";
    const after = AFTER.exec(query);
    const newer = NEWER.exec(query);
    if (after !== null || newer !== null) {
      const from = after
        ? Number(after[1]) * MS_PER_S
        : Date.now() - Number(newer?.[1]) * DAY_MS;
      g.live.set(
        ME,
        [...mail].filter(([, when]) => when >= from).map(([id]) => id)
      );
    }
    return plain(cmd, options);
  };
  return { g, run: dated };
};

describe("gmail-rescued-from-spam", () => {
  it("copies mail taken out of Spam days after it came, on the next day's look back", async (): Promise<void> => {
    const archive = await mkdtemp(join(tmpdir(), "gmail-copy-rescued-"));
    try {
      const mail = new Map<string, number>();
      const { g, run } = datedGog(mail);
      const copy = gmailCopier({
        accounts: (): string[] => ONE_ACCOUNT,
        archive,
        run,
      });
      at(0);
      await copy();
      // It came two days before the last check, into Spam; now he says it is not.
      mail.set("rescued", T0 - 2 * DAY_MS);
      g.messages.set(
        "rescued",
        got("rescued", { internalDate: T0 - 2 * DAY_MS })
      );
      at((DAY_MS + NEXT_PASS_S * MS_PER_S) / MS_PER_S);
      expect(await copy()).toBe(1);
    } finally {
      setSystemTime();
      await rm(archive, { force: true, recursive: true });
    }
  });
});

describe("gmail-junked-mail-skipped", () => {
  it("records archived Gmail message ids later moved to Spam or Trash and clears them when rescued", async (): Promise<void> => {
    const archive = await mkdtemp(join(tmpdir(), "gmail-copy-junked-"));
    try {
      const g = fakeGog();
      g.live.set(ME, ["spam-1", "keep-1"]);
      g.messages.set("spam-1", got("spam-1", { threadId: "th-spam" }));
      g.messages.set("keep-1", got("keep-1", { threadId: "th-keep" }));
      const copy = gmailCopier({
        accounts: (): string[] => ONE_ACCOUNT,
        archive,
        run: g.run,
      });
      at(0);
      expect(await copy()).toBe(2);
      const spamId = "gmail:th-spam/spam-1.mid@mail.example.com";
      const keepId = "gmail:th-keep/keep-1.mid@mail.example.com";
      expect(readSkippedGmailCopy([spamId, keepId], { archive })).toEqual(
        new Set()
      );

      // Next day: spam-1 was moved to Spam/Trash in Gmail.
      g.junk.set(ME, ["spam-1"]);
      at((DAY_MS + NEXT_PASS_S * MS_PER_S) / MS_PER_S);
      await copy();
      expect(readSkippedGmailCopy([spamId, keepId], { archive })).toEqual(
        new Set([spamId])
      );

      // Following day: rescued out of Spam/Trash.
      g.junk.set(ME, []);
      at((2 * DAY_MS + 2 * NEXT_PASS_S * MS_PER_S) / MS_PER_S);
      await copy();
      expect(readSkippedGmailCopy([spamId, keepId], { archive })).toEqual(
        new Set()
      );
    } finally {
      setSystemTime();
      await rm(archive, { force: true, recursive: true });
    }
  });
});
