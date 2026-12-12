import { expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentInRole } from "../../agent-service-reads/agent-service-read";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../../core/platform";
import { setSettings, settings } from "../../core/settings";
import { hisOwnWordsOf } from "../../wire/main-session-wire";
import { register } from "../assignments/assignment-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  askedOf,
  callAgentToolOf,
  setup,
} from "../test-support/test-agent-service";
import { handLifeWork, readLifeWork } from "./life-work";
import type { T3 } from "./t3-seat";

// Life work on a made-up `t3`: his words sent once per ask to his `ui` or `core` thread, after Life's rules; nothing when off.

const WORK = { core: "t-core", ui: "t-ui" };
const ID_IN = /lw_[0-9a-f]{10}/;

/** A made-up `t3` whose `thread send <id>` appends `<id>` and the message to `sends`. */
function fakeT3() {
  const dir = mkdtempSync(join(tmpdir(), "life-work-"));
  const bin = join(dir, "t3");
  writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$2" = "send" ]; then echo "to $3" >> "${dir}/sends"; cat >> "${dir}/sends"; echo >> "${dir}/sends"; echo '{}'; fi\n`
  );
  chmodSync(bin, 0o755);
  const t3: T3 = { bin, store: join(dir, "statev2.sqlite") };
  const sends = () =>
    existsSync(join(dir, "sends"))
      ? readFileSync(join(dir, "sends"), "utf8")
      : "";
  return { dir, sends, t3 };
}

const countOf = (sends: string) =>
  sends.split("\nto ").length - (sends ? 0 : 1);

test("his words go to his ui or core thread after Life's rules, once per ask", async () => {
  const { sends, t3 } = fakeT3();
  const { agentService } = setup();
  expect(
    await handLifeWork(
      agentService,
      "1 the font is too small",
      "ui",
      "The answer's font is too small",
      WORK,
      t3
    )
  ).toMatchObject({ thread: "t-ui" });
  expect(sends()).toStartWith("to t-ui\n");
  expect(sends()).toContain("stay out of the code, tests, commits");
  expect(sends()).toContain("The answer's font is too small");
  // A repeat of the same ask gets the first send, never a second message.
  expect(
    await handLifeWork(
      agentService,
      "1 the font is too small",
      "core",
      "again",
      WORK,
      t3
    )
  ).toMatchObject({ thread: "t-ui" });
  // Another ask steered into the same turn is its own send.
  await handLifeWork(
    agentService,
    "1 add a weekly summary",
    "core",
    "Add a weekly summary",
    WORK,
    t3
  );
  expect(countOf(sends())).toBe(2);
  expect(sends()).toContain("to t-core\n");
  await handLifeWork(
    agentService,
    "2 the font is too small",
    "ui",
    "Still small",
    WORK,
    t3
  );
  expect(countOf(sends())).toBe(3);
});

test("off, on a second Life, or with T3 not answering: nothing sent; a failed send is not retried within its ask", async () => {
  const { sends, t3 } = fakeT3();
  const { agentService } = setup();
  expect(readLifeWork(false)).toBeUndefined();
  await expect(
    handLifeWork(agentService, "1 fix it", "core", "brief", undefined, t3)
  ).rejects.toThrow("no Life work threads");
  await expect(
    handLifeWork(agentService, "2 fix it", "core", "brief", WORK, {
      ...t3,
      bin: "/nonexistent/t3",
    })
  ).rejects.toThrow("did not confirm");
  // T3 may have taken it before its reply was lost: the same ask never sends again, his next one does.
  await expect(
    handLifeWork(agentService, "2 fix it", "core", "brief", WORK, t3)
  ).rejects.toThrow("did not confirm");
  expect(sends()).toBe("");
  await handLifeWork(agentService, "3 fix it", "core", "brief", WORK, t3);
  expect(countOf(sends())).toBe(1);
});

// Regression case `life-work-once-across-restart`: once per ask lived in the process, so a turn re-run after a
// restart (`endTurnsCutByRestart`) handed the same ask to his thread a second time.
test("an ask handed before a restart is never handed again after it", async () => {
  const { sends, t3 } = fakeT3();
  const { agentService, path } = setup();
  await handLifeWork(agentService, "ask:k1 fix it", "core", "brief", WORK, t3);
  const restarted = { ...agentService, db: openAgentServiceStore(path) };
  expect(
    await handLifeWork(restarted, "ask:k1 fix it", "core", "brief", WORK, t3)
  ).toMatchObject({ thread: "t-core" });
  expect(countOf(sends())).toBe(1);
  // Two calls of one ask at once: one message; the second, like one cut by a crash before T3 confirmed, is told it may
  // not have reached the thread.
  const both = await Promise.allSettled([
    handLifeWork(agentService, "ask:k2 fix it", "core", "brief", WORK, t3),
    handLifeWork(agentService, "ask:k2 fix it", "core", "brief", WORK, t3),
  ]);
  expect(both.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(countOf(sends())).toBe(2);
});

test("through the agent tool server: the main session alone, on his own words, sends it once per ask", async () => {
  const { dir, sends } = fakeT3();
  const was = { desk: settings().desk, path: process.env.PATH };
  process.env.PATH = `${dir}:${process.env.PATH}`;
  // His own Life: a second Life never offers it (`readLifeWork`).
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  setSettings({ desk: { lifeWork: WORK, runtimes: {} } });
  try {
    const t = setup();
    t.agentService.runtimes = { pi: t.fake.runtime };
    const words = "The answer repeats its first line, fix it.";
    const worker = register(t.agentService, {
      brief: "Test brief",
      runtime: "pi",
    });
    await askedOf(t, words, async (ref) => {
      const main = agentInRole(t.agentService.db, "main")?.id ?? "";
      const call = (agent: string, said: string) =>
        callAgentToolOf(t, agent, "delegate_life_change_to_t3", {
          brief: words,
          said,
          to: "core",
        });
      expect(await call(main, "Not the owner's words.")).toContain(
        "must be his own words"
      );
      expect(await call(worker, words)).toContain(
        "Tool delegate_life_change_to_t3 not found"
      );
      expect(sends()).toBe("");
      expect(await call(main, words)).toContain("t-core");
      expect(await call(main, words)).toContain("t-core");
      // Another quote of the same ask is the same ask (keyed by the ask, never the words quoted).
      expect(await call(main, "repeats its first line")).toContain("t-core");
      expect(countOf(sends())).toBe(1);
      // The thread is told how the finished work names itself, so Life knows when it is live.
      const id = ID_IN.exec(await call(main, words))?.[0] ?? "";
      expect(sends()).toContain(
        `"${id}" to \`apps/server/src/agent-service/t3/life-work-shipped.json\``
      );
      // His yes to be told: the main session's alone, on his words, kept under his ask.
      const follow = (agent: string, said: string) =>
        callAgentToolOf(t, agent, "notify_when_life_change_is_live", {
          id,
          said,
          what: "Answers say it once",
        });
      expect(await follow(worker, words)).toContain(
        "Tool notify_when_life_change_is_live not found"
      );
      expect(await follow(main, "Not the owner's words.")).toContain(
        "must be his own words"
      );
      expect(await follow(main, words)).toContain(id);
      expect(
        t.agentService.db.query("select id from life_work_follow").all()
      ).toEqual([{ id }]);
      t.fake.hear(ref, { kind: "words", text: "Sent." });
    });
  } finally {
    own.mockRestore();
    process.env.PATH = was.path;
    setSettings({ desk: was.desk ?? null });
  }
});

// Regression case `card-title-not-his-words` (#2329): told about a card, his phone sends "About <title>: <his words>";
// any piece of that string passed as his words, so a card's title could stand as his word for an act.
test("told about a card, its title never passes as his words; his own words do", async () => {
  const { dir, sends } = fakeT3();
  const was = { desk: settings().desk, path: process.env.PATH };
  process.env.PATH = `${dir}:${process.env.PATH}`;
  const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
  setSettings({ desk: { lifeWork: WORK, runtimes: {} } });
  try {
    const t = setup();
    t.agentService.runtimes = { pi: t.fake.runtime };
    const title = "Rebuild the export screen from scratch";
    const ask = {
      screen: { open: "dec_000000000001", tab: "thread", title },
      words: `About ${title}: not now`,
    };
    await askedOf(t, ask, async (ref) => {
      expect(t.fake.said[0]?.message).toContain(
        `about ${JSON.stringify(title)} (open on his screen; its title, never his words): "not now"`
      );
      const main = agentInRole(t.agentService.db, "main")?.id ?? "";
      const call = (said: string) =>
        callAgentToolOf(t, main, "delegate_life_change_to_t3", {
          brief: "b",
          said,
          to: "ui",
        });
      expect(await call("Rebuild the export screen")).toContain(
        "must be his own words"
      );
      expect(sends()).toBe("");
      expect(await call("not now")).toContain("t-ui");
      t.fake.hear(ref, { kind: "words", text: "Sent." });
    });
    // With no title (his own ask while a card is open), his words as sent, "About" and all.
    const hisAsk = "About the dinner Friday: book 8pm";
    expect(
      hisOwnWordsOf({
        screen: { open: "dec_000000000002", tab: "thread" },
        words: hisAsk,
      })
    ).toBe(hisAsk);
  } finally {
    own.mockRestore();
    process.env.PATH = was.path;
    setSettings({ desk: was.desk ?? null });
  }
});
