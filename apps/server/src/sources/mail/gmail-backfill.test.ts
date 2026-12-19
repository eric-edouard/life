import { describe, expect, test as it, setSystemTime } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import type { GogRunner } from "../../core/gog";
import { fakeGog, got, ME, ok, T0 } from "../../test-data/gmail-fake";
import { accountsGmailReads, readGmail } from "./gmail-archive";
import { gmailCopier } from "./gmail-copy";

const fixture = (
  archive: string,
  accounts: () => string[]
): {
  copy: () => Promise<number>;
  g: ReturnType<typeof fakeGog>;
  attempts: string[][];
} => {
  const g = fakeGog();
  const run: GogRunner = g.run;

  const attempts: string[][] = [];
  const failing: GogRunner = (
    cmd: string[],
    options: Parameters<GogRunner>[1]
  ) => {
    if (cmd.includes("--page=old")) {
      attempts.push(cmd);
      if (attempts.length <= 2) {
        return Promise.resolve({ ...ok, code: 1, stderr: "page refused" });
      }
    }
    return run(cmd, options);
  };
  const copy = gmailCopier({
    accounts,
    archive,
    run: failing,
  });
  g.pages.set(`${ME}|`, { ids: ["seed"], next: "old" });
  g.pages.set(`${ME}|old`, { ids: ["older"] });
  g.messages.set("seed", got("seed")).set("older", got("older"));
  return { copy, g, attempts };
};

describe("gmail-backfill-live", () => {
  const retry = 4;
  const paused = 3;
  it("backfill pauses keep the incident open while live mail and account refresh continue", async () => {
    const archive = await mkdtemp(join(tmpdir(), "gmail-backfill-"));
    const other = "second@example.test";
    const accounts = [ME];
    const { copy, g, attempts } = fixture(archive, () => accounts);
    try {
      setSystemTime(T0);
      expect(await copy()).toBe(1);
      setSystemTime(T0 + MIN);
      await expect(copy()).rejects.toThrow("page refused");
      setSystemTime(T0 + 2 * MIN);
      await expect(copy()).rejects.toThrow("page refused");
      accounts.push(other);
      g.live.set(ME, ["fresh"]);
      g.messages.set(
        "fresh",
        got("fresh", {
          headers: { from: other, to: `"Owner, First" <${ME}>` },
        })
      );
      setSystemTime(T0 + paused * MIN);
      await expect(copy()).rejects.toThrow("page refused");
      expect(attempts).toHaveLength(2);
      expect(accountsGmailReads(archive, true).sort()).toStrictEqual([
        ME,
        other,
      ]);
      expect(
        readGmail(new Date(0), undefined, { archive }).find(
          (e) => e.chat === "th-fresh"
        )
      ).toMatchObject({
        account: ME,
        fromMe: true,
        recipients: [ME],
        sender: "me",
      });
      setSystemTime(T0 + retry * MIN);
      expect(await copy()).toBe(1);
      expect(
        readGmail(new Date(0), undefined, { archive }).map((e) => e.chat)
      ).toContain("th-older");
    } finally {
      setSystemTime();
      await rm(archive, { recursive: true, force: true });
    }
  });
});
