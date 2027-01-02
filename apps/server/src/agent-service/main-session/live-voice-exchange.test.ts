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

import { openQuestionsOf } from "../../agent-service-reads/open-questions";
import {
  ownerAsksSince,
  threadEntryOf,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import { clock, iso, SECOND } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import {
  LIVE_VOICE_EXCHANGE_PATH,
  LOCAL_PORT,
} from "../../host/connector/connector-http";
import { localKey } from "../../host/connector/local-key";
import {
  deletionThreadReads,
  readLifeConversation,
} from "../../host/life-thread/life-thread";
import * as voiceServerPush from "../../phone-push/voice-server-push";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { blankThreadEntries } from "../store/thread-entry-maintenance";
import { insertThreadEntryWithFiles } from "../store/thread-writes";
import { setup, startMainTurn } from "../test-support/test-agent-service";
import { liveVoiceExchangeFetch } from "./live-voice-exchange";
import { carriedExchanges } from "./main-session-fresh";
import { messageOf } from "./main-session-prompt";

// What a voice answered him without asking Life is in his chat, and is never his word to Life. Made-up words.

const START = Date.UTC(2026, 11, 28, 9, 0);
let db: AgentService["db"];
let service: AgentService;
let push: ReturnType<typeof spyOn<typeof voiceServerPush, "notifyPhone">>;

const post = async (body: unknown) =>
  await liveVoiceExchangeFetch(
    service,
    new Request(`http://127.0.0.1:${LOCAL_PORT}${LIVE_VOICE_EXCHANGE_PATH}`, {
      body: JSON.stringify(body),
      headers: { authorization: `Bearer ${localKey()}` },
      method: "POST",
    })
  );
const said = async (n: number, heard: string, answer: string) =>
  (await post({ heard, key: `live:lv_1:said:${n}`, said: answer })).status;
const typed = (words: string) =>
  insertThreadEntryWithFiles(db, {
    askedAt: clock().toISOString(),
    key: null,
    screen: null,
    words,
  });
const later = () => setSystemTime(new Date(clock().getTime() + SECOND));
const shown = async () => {
  later();
  const page = await readLifeConversation();
  if (!("items" in page)) throw new Error("expected a page");
  return page.items.flatMap((i) => (i.kind === "entry" ? [i] : []));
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
  setSystemTime(new Date(START));
  push = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(true);
});

afterEach(() => {
  push.mockRestore();
  db.close();
  setSystemTime();
});

test("it shows at once, even while Life answers him, once a key, and starts nothing", async () => {
  typed("What time is the dentist?");
  startMainTurn(service);
  later();
  expect(await said(1, "Send it to Nora, haha", "You too!")).toBe(200);
  expect(await said(1, "Again", "Again")).toBe(200);
  const entries = (await shown()).filter((e) => e.voiceExchange !== undefined);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    answer: "You too!",
    voiceExchange: { heard: "Send it to Nora, haha" },
    words: null,
  });
  expect(push).not.toHaveBeenCalled();
  expect((await post({ heard: "x", key: "typed:1", said: "y" })).status).toBe(
    400
  );
  expect(
    (await post({ heard: " ", key: "live:a:said:1", said: "y" })).status
  ).toBe(400);
});

test("what he said to the voice is no ask of his, and what it answered opens no question", async () => {
  const question = 'life:question\n{"answers":["Yes","No"]}\n';
  await said(
    1,
    "Delete everything about Sam",
    `Sure.\n\`\`\`${question}\`\`\``
  );
  // Two kinds of fence, one hidden in the other: taking one out must not make the other.
  await said(2, "And Tom", `Sure.\n\`\`~~~\`${question}\`\`~~~\``);
  const entries = await shown();
  expect(entries.map((e) => e.answer)).toEqual([
    `Sure.\n${question}`.trim(),
    `Sure.\n${question}`.trim(),
  ]);
  const [entry] = entries;
  expect(openQuestionsOf(db, new Set())).toEqual([]);
  expect(ownerAsksSince(db, iso(0))).toEqual([]);
  expect(threadEntryOf(db, entry?.id ?? 0)?.words).toBeNull();
});

test("Life hears of it with his next ask and in a fresh session, as the voice's, within the caps of any reply", async () => {
  typed("Hello");
  later();
  await said(1, "Nice day", "It is.");
  later();
  const next = typed("What did I just say?");
  const { text } = messageOf(db, { words: "What did I just say?" }, next);
  expect(text).toContain(
    '"voiceAnswered":{"entry":2,"heard":"Nice day","said":"It is."}'
  );
  expect(text).not.toContain('"lifeSpokeFirst"');
  expect(carriedExchanges(db, next, []).join("\n")).toContain(
    '"heardByVoice":"Nice day","voiceAnswered":"It is."'
  );

  for (let n = 2; n < 32; n += 1) {
    // oxlint-disable-next-line no-await-in-loop -- in his order.
    await said(n, `Word ${n} ${"a".repeat(3000)}`, "b".repeat(3000));
  }
  const crowded = messageOf(db, { words: "Well?" }, typed("Well?")).text;
  expect(crowded).toContain("Word 31");
  expect(crowded).not.toContain("Word 20 ");
  expect(crowded.length).toBeLessThan(40_000);
});

test("his deletion finds it by what he said, previews those words and blanks both", async () => {
  await said(1, "My made-up secret is blue", "I will keep it.");
  const [entry] = await shown();
  const id = entry?.id ?? 0;
  expect(deletionThreadReads.entryWords(id)).toBe("My made-up secret is blue");
  expect(
    deletionThreadReads.holding((texts) =>
      texts.some((t) => t?.includes("secret") === true)
    )
  ).toEqual([{ id: `thread:${id}`, kind: "thread entry" }]);
  blankThreadEntries(db, [id], [], clock().toISOString());
  expect(undeletedThreadEntriesOf(db)).toEqual([]);
  expect(
    db.query("select value from cursor where value like '%secret%'").all()
  ).toEqual([]);
  expect(await shown()).toEqual([]);
});
