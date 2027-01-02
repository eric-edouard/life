import { expect, onTestFinished, spyOn, test } from "bun:test";

import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { settings, setSettings } from "../../core/settings";
import { ask, askIdOf } from "../../host/acts/asks";
import { changeSetting } from "../../host/settings/settings-gate";
import { PARTLY_UNCONFIRMED } from "../../memory/owner-requests/send-outcome";
import * as push from "../../phone-push/voice-server-push";
import { MainSessionAsk, PENDANT_PAUSED } from "../../wire/main-session-wire";
import { saveSpokenAndForwardedOwnerAsksCursor } from "../store/agent-event-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { recordThreadEntryProgress } from "../store/thread-writes";
import { flush, setup } from "../test-support/test-agent-service";
import { liveActivityOf } from "./live-activities";
import { askLife } from "./main-session";
import {
  hisWordsIn,
  hisWordsOfThisTurn,
  sendHoldOf,
  turnsIn,
} from "./main-session-turn-state";
import { receiveSpokenAndForwardedOwnerAsks } from "./spoken-and-told-ask-intake";
import { askEntryOf, openEntry, requestSendHoldOf } from "./thread-entries";

const owner = { who: "owner" as const, text: "Tell Kit yes" };
const other = { who: "other" as const, text: "Tell Kit no" };
const unsure = { who: "unsure" as const, text: "Tell Kit maybe" };
const instruction = "delete what I just said";
type Turns = NonNullable<MainSessionAsk["press"]>["turns"];
const pressOf = (turns: Turns, id = crypto.randomUUID().toLowerCase()) => ({
  at: clock().toISOString(),
  id,
  turns,
});
const keyOf = (p: { id: string }) => askIdOf(`press:${p.id}`);
const waitFor = async (done: () => boolean) => {
  for (let i = 0; i < 60 && !done(); i += 1) await flush();
  expect(done()).toBe(true);
};
function session() {
  const { agentService: s, fake, path } = setup();
  s.runtimes = { pi: fake.runtime };
  const saved = settings();
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const notice = spyOn(push, "notifyPhone").mockResolvedValue(true);
  const activity = spyOn(push, "notifyLiveActivity").mockResolvedValue(true);
  onTestFinished(() => {
    notice.mockRestore();
    activity.mockRestore();
    setSettings({
      agentService: saved.agentService ?? null,
      voice: saved.voice ?? null,
    });
  });
  const send = (a: MainSessionAsk) => askLife(s, a, () => undefined);
  const finish = () => {
    const ref = fake.said.at(-1)?.ref ?? "";
    fake.hear(ref, { kind: "words", text: "Done." });
    fake.exit(ref, true);
  };
  return { s, fake, path, send, finish, activity };
}

const attempt = (read: () => string) => {
  try {
    return read();
  } catch {
    return "refused";
  }
};

for (const steered of [false, true]) {
  const cases: Turns[] = [
    [owner],
    [owner, other],
    [other, owner],
    [owner, unsure],
    [unsure],
    [other],
    [],
  ];
  for (const turns of cases) {
    test(`press ${turns.map((t) => t.who).join(" then ") || "silence"}, steered ${steered}`, async () => {
      const { s, fake, send, finish, activity } = session();
      const first = steered ? send({ words: "Check the tide" }) : undefined;
      if (steered) await waitFor(() => fake.said.length === 1);
      const press = pressOf(turns);
      const pending = send({ key: "phone", press });
      await waitFor(() =>
        steered ? fake.steered.length === 1 : fake.said.length === 1
      );
      const entry = askEntryOf(s.db, keyOf(press));
      // No recording and no ledger line yet: his phone matches its press by the id kept with the entry.
      expect(
        threadEntriesAskedIn(s.db, "", "9999").find((e) => e.id === entry?.id)
          ?.pressId
      ).toBe(press.id);
      const words = turns.includes(owner) ? owner.text : "";
      const message = steered ? fake.steered[0]?.text : fake.said[0]?.message;
      expect(message).toContain(
        "Get on it: answer or act on what was just heard."
      );
      expect(message).toContain(JSON.stringify(turns));
      expect(entry?.words).toBe(words);
      const turn = entry?.turn_id ?? -1;
      const state = turnsIn(s.db).get(turn)?.words.at(-1);
      expect(state).toMatchObject({
        ask: `ask:${keyOf(press)}`,
        isSpoken: true,
        isTap: !words,
        text: words || "Get on it: answer or act on what was just heard.",
      });
      const hold = turns.length === 1 && words ? undefined : PARTLY_UNCONFIRMED;
      expect(requestSendHoldOf(s.db, entry?.id ?? 0)).toBe(hold);
      expect(sendHoldOf(s, turn, state?.text ?? "")()).toBe(hold);
      expect(() => hisWordsOfThisTurn(s, turn, other.text)).toThrow(
        "ordinary card"
      );
      expect(() => hisWordsIn(s, turn, unsure.text, "consent")).toThrow();
      const kept = attempt(() =>
        hisWordsIn(s, turn, state?.text ?? "", "quote")
      );
      expect(kept).toBe(words || "refused");
      const row = {
        entry: entry?.id ?? 0,
        ask: { id: press.id, askedAt: press.at },
      };
      recordThreadEntryProgress(s.db, row.entry, {
        at: press.at,
        verb: "Checking",
        what: owner.text,
      });
      const payload = liveActivityOf(s.db, row, clock());
      expect(payload.asked).toBe("Pendant button pressed");
      for (const t of [owner, other, unsure])
        expect(JSON.stringify(payload)).not.toContain(t.text);
      expect(
        activity.mock.calls.some(
          ([update]) => update.asked === "Pendant button pressed"
        )
      ).toBe(true);
      finish();
      await Promise.all([pending, first]);
      expect(liveActivityOf(s.db, row, clock()).phase).toMatchObject({
        answered: { firstLine: "Done." },
      });
    });
  }
}

test("a second transcript while the turn is claimed joins it without steering", async () => {
  const { s, send, fake, finish } = session();
  const press = pressOf([owner, other]);
  const first = send({ press, key: "first" });
  await waitFor(() => fake.said.length === 1);
  const retry = send({ press: { ...press, turns: [unsure] }, key: "retry" });
  finish();
  expect(await retry).toEqual(await first);
  expect(fake.said).toHaveLength(1);
  expect(fake.steered).toHaveLength(0);
  expect(askEntryOf(s.db, keyOf(press))?.words).toBe(owner.text);
});

for (const heldFirst of [true, false]) {
  test(`same owner quote uses the latest ask's hold, held first ${heldFirst}`, async () => {
    const { s, send, fake, finish } = session();
    const first = pressOf(heldFirst ? [owner, other] : [owner]);
    const second = pressOf(heldFirst ? [owner] : [owner, other]);
    const one = send({ key: "one", press: first });
    await waitFor(() => fake.said.length === 1);
    const two = send({ key: "two", press: second });
    await waitFor(() => fake.steered.length === 1);
    const turn = askEntryOf(s.db, keyOf(first))?.turn_id ?? 0;
    expect(sendHoldOf(s, turn, owner.text)()).toBe(
      heldFirst ? undefined : PARTLY_UNCONFIRMED
    );
    finish();
    await Promise.all([one, two]);
  });
}

test("a silent press uses today's setting but gives no send or deletion now, next turn or after restart", async () => {
  const { s, send, fake, finish, path } = session();
  const press = pressOf([]);
  await changeSetting(
    [{ key: "voice.pressInstruction", value: instruction }],
    "Set my button",
    "spoken"
  );
  for (let i = 0; i < 3; i += 1) {
    const key = i === 0 ? keyOf(press) : `next-${i}`;
    if (i === 2) s.db = openAgentServiceStore(path);
    const pending = send(
      i === 0 ? { press, key } : { key, words: "What time is it?" }
    );
    await waitFor(() => fake.said.length === i + 1);
    const turn = askEntryOf(s.db, key)?.turn_id ?? 0;
    expect(() => hisWordsIn(s, turn, instruction, "consent")).toThrow();
    expect(() => hisWordsIn(s, turn, instruction, "quote")).toThrow();
    expect(() => hisWordsOfThisTurn(s, turn, instruction)).toThrow();
    expect(askEntryOf(s.db, keyOf(press))?.words).toBe("");
    finish();
    await pending;
  }
  expect(fake.said[0]?.message).toContain(instruction);
});

for (const recordedFirst of [true, false]) {
  test(`different transcripts after restart, recording first ${recordedFirst}`, async () => {
    const { s, send, fake, finish, path } = session();
    const press = pressOf([owner]);
    const key = keyOf(press);
    const record = async () => {
      const ref = `press:${press.id}`;
      ask(
        { at: press.at, ref, quote: "Recorded words" },
        {
          agent: AGENT_SERVICE_ID,
          trigger: "press",
          pressTurns: [{ who: "owner", text: "Recorded words" }],
        },
        "watch",
        "press"
      );
      saveSpokenAndForwardedOwnerAsksCursor(s.db, {
        line: 100000,
        waiting: [key],
      });
      await receiveSpokenAndForwardedOwnerAsks(s);
    };
    const pending = recordedFirst ? record() : send({ press, key: "phone" });
    await waitFor(() => fake.said.length === 1);
    finish();
    await pending;
    await waitFor(() => Boolean(askEntryOf(s.db, key)?.answered_at));
    s.db = openAgentServiceStore(path);
    await (recordedFirst ? send({ press, key: "retry" }) : record());
    expect(fake.said).toHaveLength(1);
    expect(askEntryOf(s.db, key)).toMatchObject({
      words: recordedFirst ? "Recorded words" : owner.text,
      answer: "Done.",
    });
  });
  test(`unclaimed entry takes arriving words and retains either hold, first held ${recordedFirst}`, async () => {
    const { s, send, fake, finish, path } = session();
    const press = pressOf(recordedFirst ? [owner] : [owner, unsure]);
    const key = keyOf(press);
    const id = openEntry(s.db, {
      key,
      words: "Old words",
      isPartlyUnconfirmed: recordedFirst ? true : undefined,
    });
    s.db = openAgentServiceStore(path);
    const pending = send({ press, key: "retry" });
    await waitFor(() => fake.said.length === 1);
    expect(askEntryOf(s.db, key)).toMatchObject({ id, words: owner.text });
    expect(requestSendHoldOf(s.db, id)).toBe(PARTLY_UNCONFIRMED);
    expect(fake.said[0]?.message).not.toContain("Old words");
    finish();
    await pending;
  });
}

const pausedPress = () => ({ ...pressOf([]), isPaused: true as const });

for (const [end, said, answered, kept] of [
  [
    "says nothing",
    null,
    { kind: "reply", text: PENDANT_PAUSED },
    { answer: PENDANT_PAUSED, error: null },
  ],
  [
    "answers",
    "Your next one is at 3.",
    { kind: "reply", text: "Your next one is at 3." },
    { answer: "Your next one is at 3.", error: null },
  ],
  ["fails", null, { kind: "error" }, { error: expect.any(String) as unknown }],
] as const) {
  test(`a press on a paused pendant, the turn ${end}`, async () => {
    const { s, fake, send } = session();
    const press = pausedPress();
    const pending = send({ key: "phone", press });
    await waitFor(() => fake.said.length === 1);
    expect(fake.said[0]?.message).toContain("The pendant was paused");
    expect(fake.said[0]?.message).not.toContain("Speech just before the press");
    const ref = fake.said[0]?.ref ?? "";
    if (said) fake.hear(ref, { kind: "words", text: said });
    fake.exit(ref, end !== "fails");
    expect(await pending).toMatchObject(answered);
    const [row] = threadEntriesAskedIn(s.db, "", "9999");
    expect(row).toMatchObject({
      isPendantPaused: 1,
      pressId: press.id,
      ...kept,
    });
  });
}

test("words that arrive for an unclaimed paused press leave it no longer paused", async () => {
  const { s, send, finish, fake, path } = session();
  const press = pressOf([owner]);
  const key = keyOf(press);
  openEntry(s.db, { key, press: { ...press, isPaused: true, turns: [] } });
  s.db = openAgentServiceStore(path);
  const pending = send({ press, key: "retry" });
  await waitFor(() => fake.said.length === 1);
  finish();
  await pending;
  expect(threadEntriesAskedIn(s.db, "", "9999")).toMatchObject([
    { isPendantPaused: 0, words: owner.text },
  ]);
});

test("a paused press while Life answers something else says so itself", async () => {
  const { s, fake, send } = session();
  const typed = send({ words: "Check the tide" });
  await waitFor(() => fake.said.length === 1);
  const ref = fake.said[0]?.ref ?? "";
  fake.hear(ref, { kind: "words", message: "m1", text: "High at 6." });
  const paused = send({ key: "phone", press: pausedPress() });
  await waitFor(() => fake.steered.length === 1);
  await flush();
  fake.exit(ref, true);
  expect(await typed).toMatchObject({ kind: "reply", text: "High at 6." });
  expect(await paused).toMatchObject({ kind: "reply", text: PENDANT_PAUSED });
  expect(threadEntriesAskedIn(s.db, "", "9999")).toMatchObject([
    { answer: "High at 6.", replyEntry: null },
    { answer: PENDANT_PAUSED, isPendantPaused: 1, replyEntry: null },
  ]);
});

for (const worked of [false, true]) {
  test(`a silent paused press never answers what he typed, Life at work on it ${worked}`, async () => {
    const { fake, send } = session();
    const press = () => send({ key: "phone", press: pausedPress() });
    const type = () => send({ words: "Check the tide" });
    const first = worked ? type() : press();
    await waitFor(() => fake.said.length === 1);
    const second = worked ? press() : type();
    await waitFor(() => fake.steered.length === 1);
    await flush();
    const ref = fake.said[0]?.ref ?? "";
    if (worked) {
      fake.hear(ref, {
        id: "t1",
        kind: "working",
        state: "completed",
        title: "Read",
      });
    }
    fake.exit(ref, true);
    const [typed, paused] = worked ? [first, second] : [second, first];
    expect(await paused).toMatchObject({ kind: "reply", text: PENDANT_PAUSED });
    expect(await typed).toMatchObject({ kind: "error" });
  });
}

test("what he typed that may not have reached Life says so, beside a silent paused press", async () => {
  const { fake, send } = session();
  const paused = send({ key: "phone", press: pausedPress() });
  await waitFor(() => fake.said.length === 1);
  const lost = Promise.withResolvers<void>();
  fake.duringSteer = () => {
    lost.resolve();
    return Promise.reject(new Error("The connection dropped"));
  };
  const typed = send({ words: "Check the tide" });
  await lost.promise;
  await flush();
  fake.exit(fake.said[0]?.ref ?? "", true);
  expect(await paused).toMatchObject({ kind: "reply", text: PENDANT_PAUSED });
  expect(await typed).toMatchObject({
    kind: "error",
    what: expect.stringContaining("may not have got this") as unknown,
  });
});

test("a silent turn he also typed into still says it has no answer", async () => {
  const { s, fake, send } = session();
  const typed = send({ words: "Check the tide" });
  await waitFor(() => fake.said.length === 1);
  const paused = send({ key: "phone", press: pausedPress() });
  await waitFor(() => fake.steered.length === 1);
  fake.exit(fake.said[0]?.ref ?? "", true);
  expect(await typed).toMatchObject({ kind: "error" });
  await paused;
  expect(threadEntriesAskedIn(s.db, "", "9999")).toHaveLength(2);
});

for (const pausedFirst of [true, false]) {
  test(`the paused press and the recording give one entry, paused first ${pausedFirst}`, async () => {
    const { s, fake, send, finish } = session();
    const heard = pressOf([owner]);
    const paused = { ...heard, isPaused: true as const, turns: [] };
    const one = send({ key: "one", press: pausedFirst ? paused : heard });
    await waitFor(() => fake.said.length === 1);
    const two = send({ key: "two", press: pausedFirst ? heard : paused });
    finish();
    expect(await two).toEqual(await one);
    expect(fake.said).toHaveLength(1);
    expect(threadEntriesAskedIn(s.db, "", "9999")).toHaveLength(1);
  });
}

test("press input bounds and host-only confirmation", () => {
  const press = pressOf([owner]);
  const valid = { press, key: "key" };
  expect(MainSessionAsk.safeParse(valid).success).toBe(true);
  for (const bad of [
    { press },
    { ...valid, isPartlyUnconfirmed: true },
    { ...valid, press: { ...press, isPaused: true } },
    { ...valid, press: { ...press, isPaused: false, turns: [] } },
    { ...valid, press: { ...press, turns: [{ who: "me", text: "Hi" }] } },
    {
      ...valid,
      press: { ...press, turns: [{ ...owner, text: "x".repeat(8001) }] },
    },
    {
      ...valid,
      press: {
        ...press,
        turns: Array.from({ length: 129 }, () => ({ ...owner })),
      },
    },
  ])
    expect(MainSessionAsk.safeParse(bad).success).toBe(false);
});
