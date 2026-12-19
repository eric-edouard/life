import { Database } from "bun:sqlite";
import { describe, expect, test as it, setSystemTime, spyOn } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { clock, DAY } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { pushIdOf } from "../../core/push-id";
import { setSettings } from "../../core/settings";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readLifeConversation } from "./life-thread";

const TEN_DAYS = 10;
const FIXTURE_NOW = new Date("2026-12-06T12:00:00.000Z");

interface ThreadPageItem {
  answer?: string;
  follows?: number | null;
  handed?: { matter: string | null; matterStatus?: string }[];
  id?: number;
  progress?: { at: string; verb: string; what: string };
  words?: string;
}

interface ThreadPageResult {
  items: ThreadPageItem[];
  matchedEntryId?: number | null;
}

const readThreadPage = async (pushId: string): Promise<ThreadPageResult> => {
  const raw: unknown = await readLifeConversation({ pushId });
  if (typeof raw !== "object" || raw === null || !("items" in raw)) {
    throw new Error("unexpected thread page shape");
  }
  const rec: { items?: unknown; matchedEntryId?: unknown } = raw;
  return {
    items: Array.isArray(rec.items) ? rec.items : [],
    matchedEntryId:
      typeof rec.matchedEntryId === "number" ? rec.matchedEntryId : undefined,
  };
};

const setupThreadPushFixture = async (): Promise<{
  cleanup: () => void;
  db: Database;
}> => {
  await rm(OWNER_REQUESTS, { force: true });
  setSystemTime(FIXTURE_NOW);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  await rm(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  await mkdir(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_a', 'agt_a', '', 'owner', '')"
  );
  db.run(
    "insert into agent (id, status, created_at, brief, runtime, folder) values ('agt_a', 'active', '', '', 'claude', '')"
  );
  const who = await import("../../memory/people/read-people");
  const people = await who.readPeople();
  const mattersMod = await import("../../memory/matters/matters");
  const fakeMatter: Awaited<
    ReturnType<typeof mattersMod.readMatterBook>
  >[number] = JSON.parse(
    JSON.stringify({ id: "mat_flight", status: "waiting_on_someone" })
  );
  const spies = [
    spyOn(await import("./inbox"), "readOpenRequests").mockResolvedValue([]),
    spyOn(who, "readPeople").mockResolvedValue(people),
    spyOn(mattersMod, "matterBookStampOf").mockReturnValue(
      `stamp-${clock().getTime()}`
    ),
    spyOn(mattersMod, "readMatterBook").mockResolvedValue([fakeMatter]),
  ];
  return {
    cleanup: (): void => {
      for (const s of spies) {
        s.mockRestore();
      }
      db.close();
      setSystemTime();
    },
    db,
  };
};

const seedHeardAndOldExchanges = (
  db: Database
): { heardId: number; oldId: number } => {
  const oldTime = new Date(clock().getTime() - TEN_DAYS * DAY).toISOString();
  const nowIso = clock().toISOString();
  const heardRow = db
    .query<{ id: number }, [string]>(
      "insert into thread_entry (asked_at, words) values (?, 'What time is my flight?') returning id"
    )
    .get(nowIso);
  if (!heardRow) {
    throw new Error("missing heard row");
  }
  db.run("insert into cursor (name, value) values (?, ?)", [
    `thread_progress:${heardRow.id}`,
    JSON.stringify({ at: nowIso, verb: "Checked", what: "flight updates" }),
  ]);
  db.run("update assignment set matter_id = 'mat_flight' where id = 'asg_a'");
  const oldRow = db
    .query<{ id: number }, [string]>(
      "insert into thread_entry (asked_at, words, answer, answered_at) values (?1, 'Check hotel checkout', 'Checkout moved to 13:00.', ?1) returning id"
    )
    .get(oldTime);
  if (!oldRow) {
    throw new Error("missing old row");
  }
  db.run(
    "insert into handed_work (entry_id, assignment_id, kind, handed_at) values (?1, 'asg_a', 'research', ?2)",
    [oldRow.id, oldTime]
  );
  db.run(
    "insert into thread_entry (asked_at, answer, answered_at, follows) values (?1, 'Confirmed late checkout with reception.', ?1, ?2)",
    [oldTime, oldRow.id]
  );
  return { heardId: heardRow.id, oldId: oldRow.id };
};

describe("life-thread pushId lookup", (): void => {
  it("read_life_conversation resolves heard progress, older answer with late reply and matter status, and unknown pushId", async (): Promise<void> => {
    const { cleanup, db } = await setupThreadPushFixture();
    try {
      const { heardId, oldId } = seedHeardAndOldExchanges(db);
      const heardPage = await readThreadPage(pushIdOf(`thread:${heardId}`));
      expect(heardPage.matchedEntryId).toBe(heardId);
      expect(heardPage.items).toHaveLength(1);
      expect(heardPage.items[0]?.words).toBe("What time is my flight?");
      expect(heardPage.items[0]?.progress).toMatchObject({
        verb: "Checked",
        what: "flight updates",
      });

      const answerPage = await readThreadPage(pushIdOf(`thread:${oldId}`));
      expect(answerPage.matchedEntryId).toBe(oldId);
      expect(answerPage.items.map((i) => i.answer)).toStrictEqual([
        "Checkout moved to 13:00.",
        "Confirmed late checkout with reception.",
      ]);
      expect(answerPage.items[0]?.handed?.[0]?.matterStatus).toBe(
        "waiting_on_someone"
      );

      const missing = await readThreadPage("0000000000000000");
      expect(missing.matchedEntryId).toBeUndefined();
      expect(missing.items).toStrictEqual([]);
    } finally {
      cleanup();
    }
  });
});
