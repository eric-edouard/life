import { describe, expect, spyOn, test } from "bun:test";

import * as styleRead from "../../memory/communication-styles/record-style-wants";
import * as matterList from "../../memory/matters/matter-list";
import { nextStepNow } from "../../memory/matters/matters";
import * as personParts from "../../personal/person-parts";
import * as speakers from "../../sources/voice-server/voice-server-speakers";
import * as inbox from "../owner-requests/inbox";
import {
  matterRowsNowOf,
  readMatterRowsNow,
  readPeopleAndOrganizations,
} from "./matter-rows";

// The one matter row composition, on made-up matters and requests for the owner.

const row = (id: string, kind = "do", status = "moving") => ({
  id,
  nextStep: { kind },
  status,
});
/** An open check on matter `id`: a name blocks him, an ending only improves. */
const check = (id: string, group: "ending" | "name") => ({
  deadline: null,
  group,
  matter: { id, name: `Matter ${id}` },
  ridesOn: { matterIds: [], matters: 1, observations: 0, pages: 0 },
  subject: null,
});

test("a row needs him for his own next step or a check that blocks him, never for one that only improves or a stuck matter's", () => {
  const rows = matterRowsNowOf(
    [
      row("own", "wait_owner"),
      row("stuck", "wait_owner", "stuck"),
      row("blocked"),
      row("improved"),
      row("calm"),
    ],
    [check("blocked", "name"), check("improved", "ending")]
  );
  expect(
    rows.map((r) => [r.id, r.pendingOwnerRequestCount, r.needsYou])
  ).toEqual([
    ["own", 0, true],
    ["stuck", 0, false],
    ["blocked", 1, true],
    ["improved", 0, false],
    ["calm", 0, false],
  ]);
});

test("the agent service's count: an open request on a matter's step makes its next step his", () => {
  const v = {
    id: "decided",
    nextStep: { kind: "do", text: "Do it" },
    status: "moving",
    steps: [{ ref: "obs_decided" }],
  };
  const requestsForOwner = [{ question: "Which?", subject: "obs_decided" }];
  const [r] = matterRowsNowOf(
    [{ ...v, nextStep: nextStepNow(v as never, requestsForOwner) }],
    []
  );
  expect(r?.needsYou).toBe(true);
});

test("a person's read and read_matters take their rows from one reader, read again only when the owner request key moves", async () => {
  const open = spyOn(matterList, "openMatters").mockResolvedValue({
    matters: [],
  } as never);
  const requestsForOwner = spyOn(
    inbox,
    "readOpenRequestsAndKey"
  ).mockResolvedValue({
    requestsForOwner: [],
    key: "one reader",
    generation: 1,
  });
  try {
    const first = await readMatterRowsNow();
    // Read once per key: the same key reads nothing again; a new owner request key (it covers Life's icon picks) reads
    // again. The version is the answer's: the same rows, the same version.
    expect(await readMatterRowsNow()).toBe(first);
    expect(open).toHaveBeenCalledTimes(1);
    requestsForOwner.mockResolvedValue({
      requestsForOwner: [],
      key: "a new reader",
      generation: 2,
    });
    expect((await readMatterRowsNow()).version).toBe(first.version);
    requestsForOwner.mockResolvedValue({
      requestsForOwner: [],
      key: "a new reader",
      generation: 3,
    });
    open.mockResolvedValue({
      matters: [{ id: "matter_000000000001" }],
    } as never);
    expect((await readMatterRowsNow()).version).not.toBe(first.version);
    expect(open).toHaveBeenCalledTimes(3);
    requestsForOwner.mockResolvedValue({
      requestsForOwner: [],
      key: "a pick landed",
      generation: 3,
    });
    await readMatterRowsNow();
    const expectedReads = 4;
    expect(open).toHaveBeenCalledTimes(expectedReads);
  } finally {
    open.mockRestore();
    requestsForOwner.mockRestore();
  }
});

test("a known person read by a mail address no paged person has keeps their whole read, with the mail's style; no one by it reads the mail's style alone", async () => {
  const mailStyle = {
    address: "bob@example.com",
    communicationStyle: [],
    communicationStyleState: { state: "being made" as const },
  };
  const style = spyOn(styleRead, "readMailStyleNow").mockResolvedValue(
    mailStyle
  );
  const read = spyOn(personParts, "readPerson");
  try {
    read.mockResolvedValue({
      communicationStyle: [],
      communicationStyleState: { digest: "none" },
      name: "Test Bob",
      open: [],
    });
    expect(await readPeopleAndOrganizations("bob@example.com")).toEqual({
      communicationStyle: [],
      communicationStyleState: { state: "being made" },
      name: "Test Bob",
      open: [],
    });
    read.mockResolvedValue({ near: [], noOne: "bob@example.com" });
    expect(await readPeopleAndOrganizations("bob@example.com")).toEqual(
      mailStyle
    );
    // A part read is the person's own, and leaves no want.
    style.mockClear();
    read.mockResolvedValue({ evidence: [] });
    expect(
      await readPeopleAndOrganizations("bob@example.com", { part: "page" })
    ).toEqual({ evidence: [] });
    expect(style).not.toHaveBeenCalled();
  } finally {
    style.mockRestore();
    read.mockRestore();
  }
});

describe("matter row dependencies", () => {
  test("matter-rows-without-voice: listing open matters never waits for the naming queue", async () => {
    const queue = spyOn(speakers, "readNamingQueue").mockRejectedValue(
      new Error("unexpected naming queue read")
    );
    try {
      const rows = await readMatterRowsNow({ state: "open" });
      expect(queue).not.toHaveBeenCalled();
      queue.mockResolvedValue([]);
      const full = await inbox.readOpenRequestsAndKey();
      expect(queue).toHaveBeenCalledTimes(1);
      const book = await matterList.openMatters({ state: "open" });
      expect(rows.matters).toStrictEqual(
        matterRowsNowOf(book.matters, full.requestsForOwner)
      );
    } finally {
      queue.mockRestore();
    }
  });
});
