import { describe, expect, it, setSystemTime } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGog, got, ME, T0 } from "../../test-data/gmail-fake";
import { readGmail } from "./gmail-archive";
import { gmailCopier } from "./gmail-copy";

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
