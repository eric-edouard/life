import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { clock, iso, MIN, SECOND } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { readLifeConversation } from "../../host/life-thread/life-thread";
import * as ownerState from "../../host/owner-requests/owner-state";
import * as voiceServerPush from "../../phone-push/voice-server-push";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore, writing } from "../store/agent-service-writes";
import {
  insertLateReplyEntry,
  insertNoticeEntry,
  insertPeerEntry,
} from "../store/thread-notice-writes";
import {
  oweThreadPush,
  readUnsentThreadPushes,
} from "../store/thread-push-queue";
import { insertThreadEntryWithFiles } from "../store/thread-writes";
import {
  flush,
  seeding,
  setup,
  startMainTurn,
} from "../test-support/test-agent-service";
import { startThreadPushRetries } from "./thread-pushes";

// Nothing of Life's lands in his thread while the main session answers him (his words of 28 Dec 2026). Made-up words.

const START = Date.UTC(2026, 11, 28, 9, 0);
let db: AgentService["db"];
let service: AgentService;
let push: ReturnType<typeof spyOn<typeof voiceServerPush, "notifyPhone">>;
let moment: { mockRestore: () => void };

const at = (ms: number) => setSystemTime(new Date(START + ms));
const nowIso = () => clock().toISOString();

const ask = (words: string) =>
  insertThreadEntryWithFiles(db, {
    askedAt: nowIso(),
    key: null,
    screen: null,
    words,
  });
let turn: ReturnType<typeof startMainTurn>;
const startTurn = () => {
  turn = startMainTurn(service);
};
const post = (follows: number, answer: string, kind?: string) => {
  const id = insertLateReplyEntry(db, {
    answer,
    assignmentId: null,
    at: nowIso(),
    follows,
    kind,
    refs: [],
  });
  if (id === null) {
    throw new Error("not posted");
  }
  writing(db, () => oweThreadPush(db, "thread.answered", id, clock()));
  return id;
};
const tick = async () => {
  startThreadPushRetries(db);
  await flush();
};
const shown = async (o: Parameters<typeof readLifeConversation>[0] = {}) => {
  // A page ends just before the instant it is read.
  setSystemTime(new Date(clock().getTime() + 1));
  const page = await readLifeConversation(o);
  if (!("items" in page)) {
    throw new Error("expected a page");
  }
  return page.items.flatMap((i) =>
    "answer" in i && typeof i.answer === "string" ? [i.answer] : []
  );
};

beforeEach(() => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  db = openAgentServiceStore(AGENT_SERVICE_STORE);
  service = { ...setup().agentService, db };
  at(0);
  push = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(true);
  moment = spyOn(ownerState, "ownerMomentNow").mockResolvedValue({
    line: "available",
  });
});

afterEach(() => {
  push.mockRestore();
  moment.mockRestore();
  db.close();
  setSystemTime();
});

test("hold-result: a worker's result during a turn is in his thread and rings once, only after it", async () => {
  const earlier = ask("Find the made-up quotes");
  at(MIN);
  ask("What time is the dentist?");
  startTurn();
  at(MIN + SECOND);
  post(earlier, "Three quotes found.");
  await tick();
  expect(await shown()).toEqual([]);
  expect(push).not.toHaveBeenCalled();
  expect(readUnsentThreadPushes(db)).toMatchObject([{ attempts: 0 }]);
  at(2 * MIN);
  turn.end();
  await tick();
  await tick();
  expect(await shown()).toEqual(["Three quotes found."]);
  expect(push).toHaveBeenCalledTimes(1);
});

test("hold-notices: Life's notice and a peer's reply wait too", async () => {
  startTurn();
  at(SECOND);
  insertNoticeEntry(db, { answer: "A notice.", at: nowIso(), refs: [] });
  insertPeerEntry(db, {
    answer: "A peer's reply.",
    at: nowIso(),
    key: "peer:1",
    kind: "peer_reply",
    refs: [],
  });
  expect(await shown()).toEqual([]);
  turn.end();
  expect(await shown()).toEqual(["A notice.", "A peer's reply."]);
});

test("hold-question: a held result's question can't be tapped before it shows", async () => {
  const earlier = ask("Which van?");
  startTurn();
  at(SECOND);
  post(
    earlier,
    'Two fit.\n```life:question\n{"answers":["Small","Large"]}\n```'
  );
  at(2 * SECOND);
  const questions = async () => {
    const page = await readLifeConversation();
    return "openQuestions" in page ? page.openQuestions : undefined;
  };
  expect(await questions()).toEqual([]);
  turn.end();
  expect(await questions()).toHaveLength(1);
});

test("hold-never: his own words, a file alone, a delivered part, a ring, news already written and what came before the turn all show", async () => {
  const before = ask("Find the made-up quotes");
  post(before, "Came before.");
  at(MIN);
  const entry = ask("Read me the plan in parts");
  startTurn();
  at(MIN + SECOND);
  post(entry, "Part one.", "delivered_part");
  post(entry, "Call the plumber.", "reminder");
  post(entry, "The form closes at six.", "told_now");
  ask("And the dentist?");
  insertThreadEntryWithFiles(db, {
    askedAt: nowIso(),
    files: [{ id: `file_${"a".repeat(64)}`, name: "a.png", type: "image/png" }],
    key: null,
    screen: null,
    words: "",
  });
  expect(await shown()).toEqual([
    "Came before.",
    "Part one.",
    "Call the plumber.",
    "The form closes at six.",
  ]);
  const page = await readLifeConversation();
  expect(
    "items" in page &&
      page.items.filter((i) => "words" in i && typeof i.words === "string")
  ).toHaveLength(4);
});

test("hold-long-turn: a turn over 10 minutes holds nothing more", async () => {
  const entry = ask("Dig into it");
  startTurn();
  at(MIN);
  post(entry, "A worker's news.");
  at(10 * MIN - SECOND);
  await tick();
  expect(await shown()).toEqual([]);
  at(10 * MIN);
  await tick();
  expect(await shown()).toEqual(["A worker's news."]);
  expect(push).toHaveBeenCalledTimes(1);
});

test("hold-restart: what waited when the helper stopped is sent by the next one", async () => {
  const entry = ask("Dig into it");
  startTurn();
  at(SECOND);
  post(entry, "A worker's news.");
  await tick();
  db.close();
  db = openAgentServiceStore(AGENT_SERVICE_STORE);
  service = { ...setup().agentService, db };
  at(MIN);
  // The next helper cuts the turn it finds open.
  seeding(db).run("update turn set ended_at = ?", [nowIso()]);
  await tick();
  expect(push).toHaveBeenCalledTimes(1);
});

test("hold-older-page: a page before the turn is the same", async () => {
  const entry = ask("Yesterday's ask");
  post(entry, "Yesterday's answer.");
  const day = 24 * 60 * MIN;
  at(day);
  const before = iso(START + day);
  const without = await shown({ before });
  startTurn();
  expect(await shown({ before })).toEqual(without);
  expect(without).toEqual(["Yesterday's answer."]);
});
