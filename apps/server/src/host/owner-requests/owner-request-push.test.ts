import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  spyOn,
  test,
} from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
import { basename, dirname } from "node:path";

import { clock, DAY, HOUR } from "../../core/clock";
import { onFileChange } from "../../core/file-trigger";
import * as files from "../../core/files";
import * as jsonl from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { logEvents, logFileOf } from "../../core/log";
import { pushIdOf } from "../../core/push-id";
import { cursorAt } from "../../memory/asks/draft";
import * as corrections from "../../memory/corrections/corrections";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { appendOwnerInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { editDraftByHand } from "../../memory/owner-requests/hand-edit";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import * as checks from "../../memory/owner-requests/owner-request-model";
import { typedRequestOf } from "../../memory/owner-requests/request-submission";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import * as memoryLock from "../../memory/store/memory-lock";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import * as voiceServerPush from "../../sources/voice-server/voice-server-push";
import { scriptedWatch } from "../../test-data/file-trigger-test-watch";
import { seedMatterEvents } from "../../test-data/test-matters";
import { CHAT_MARKS } from "../messaging/chat-marks";
import {
  OWNER_REQUESTS_TRIGGER,
  pushLevelOf,
  pushNewRequestsForOwner,
  pushNewRequestsIfChanged,
  SEEN,
} from "./owner-request-push";

const later = (days: number) => new Date(clock().getTime() + days * DAY);
const card = (
  n: number,
  kind: "agent question" | "voice" | "person" | "name" = "agent question"
) =>
  ({
    deadline: kind === "agent question" ? later(2).toISOString() : null,
    draft: null,
    group: kind === "person" ? "guessed person" : kind,
    kind,
    pushId: n.toString(16).padStart(16, "0"),
    question: "Pay Kit's invoice?",
    ref: `dec_${n}`,
    subject: null,
    title: "It is due.",
  }) as checks.InboxRequestForOwner;
const cards = (
  n: number,
  kind?: "agent question" | "voice" | "person" | "name"
) => Array.from({ length: n }, (_, i) => card(i + 1, kind));
const alone = (n: number) => ({
  kind: "requestForOwner.new" as const,
  level: "active" as const,
  pushId: card(n).pushId,
});

let open = cards(0);
let look: ReturnType<typeof spyOn<typeof checks, "readRequestsForOwner">>;
let push: ReturnType<typeof spyOn<typeof voiceServerPush, "notifyPhone">>;
const clean = () => {
  rmSync(SEEN, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(CORRECTIONS, { force: true });
};
beforeEach(() => {
  clean();
  look = spyOn(checks, "readRequestsForOwner").mockImplementation(() =>
    Promise.resolve(open)
  );
  push = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(true);
});
afterEach(() => {
  look.mockRestore();
  push.mockRestore();
  clean();
});
test("the first run pushes nothing and sees every open card; a new one pushes with its kind and its id", async () => {
  open = cards(265);
  await pushNewRequestsForOwner();
  expect(push).not.toHaveBeenCalled();
  open = [...cards(265), card(266)];
  await pushNewRequestsForOwner();
  expect(push.mock.calls).toEqual([[alone(266)]]);
  await pushNewRequestsForOwner();
  expect(push).toHaveBeenCalledTimes(1);
});

// 17 Dec 2026: a slow card push could not be read from the logs: its accepted line now names its card and its time.
describe("an accepted push's log line", () => {
  test("names its card's id and how long the voice server took, never its words", async () => {
    open = cards(1);
    await pushNewRequestsForOwner();
    open = cards(2);
    await pushNewRequestsForOwner();
    const accepted = logEvents(
      logFileOf(clock().toISOString()),
      "requestForOwner.push_accepted"
    ).filter((l) => l.pushId === card(2).pushId);
    expect(accepted).toMatchObject([{ pushId: card(2).pushId, ref: "dec_2" }]);
    expect(typeof accepted[0]?.ms).toBe("number");
    expect(JSON.stringify(accepted)).not.toContain("invoice");
  });
});

test("migrated history keeps a whole inbox quiet and pushes a new request only once", async () => {
  open = cards(1);
  files.writeJson(SEEN, {
    open: [card(1).pushId],
    seen: { [card(1).pushId]: clock().toISOString().slice(0, 10) },
  });
  await pushNewRequestsForOwner();
  expect(push).not.toHaveBeenCalled();
  open = cards(2);
  await pushNewRequestsForOwner();
  await pushNewRequestsForOwner();
  expect(push.mock.calls).toStrictEqual([[alone(2)]]);
});
test("every new request pushes alone, with its id", async () => {
  open = cards(2);
  await pushNewRequestsForOwner();
  open = cards(9);
  await pushNewRequestsForOwner();
  expect(push.mock.calls.map(([p]) => p)).toEqual(
    [3, 4, 5, 6, 7, 8, 9].map(alone)
  );
});

test("Life's own checks push nothing: a new one tells his phone no word at all", async () => {
  open = cards(2);
  await pushNewRequestsForOwner();
  // A name with no person blocks; a voice to name never does (his yes of 26 Nov 2026): neither pushes.
  open = [
    ...cards(2),
    ...cards(10, "person").slice(2),
    card(11, "name"),
    card(12, "voice"),
  ];
  await pushNewRequestsForOwner();
  expect(push).not.toHaveBeenCalled();
});

test("a voice card whose question changes (a new suggested person, a grown group) is not pushed again; its old notification is removed (life#1011)", async () => {
  const asked = (ref: string) => ({
    ...card(1, "voice"),
    pushId: pushIdOf(ref),
    ref,
  });
  open = [asked("voice:g1~0a1b2c3d")];
  await pushNewRequestsForOwner();
  open = [asked("voice:g1~0a1b2c3d"), asked("voice:g2~0a1b2c3d")];
  await pushNewRequestsForOwner();
  const before = push.mock.calls.length;
  open = [asked("voice:g1~0a1b2c3d~person:kit"), asked("voice:g2~4e5f6a7b")];
  await pushNewRequestsForOwner();
  expect(push.mock.calls.slice(before)).toEqual([
    [
      {
        kind: "requestsForOwner.removed",
        removed: [pushIdOf("voice:g1~0a1b2c3d"), pushIdOf("voice:g2~0a1b2c3d")],
      },
    ],
  ]);
});

test("a delivered card's push: time-sensitive within 3 hours of its deadline, else lowered by quiet, raised by interrupt", () => {
  const now = clock();
  const at = (hours: number) => ({
    deadline: new Date(now.getTime() + hours * 3_600_000).toISOString(),
  });
  const quiet = {
    at: "2026-12-01T09:00:00.000Z",
    effect: { about: "all", kind: "quiet" },
  } as const;
  const interrupt = {
    at: "2026-12-02T09:00:00.000Z",
    effect: { about: "all", kind: "interrupt" },
  } as const;
  const onVisa = { about: "matter:visa", kind: "interrupt" } as const;
  expect(pushLevelOf(at(2), [quiet], now)).toBe("time-sensitive");
  expect(pushLevelOf(at(5), [], now)).toBe("active");
  // A passed deadline is urgent no more (card-past-deadline): the card stays his, its asker already took its silence.
  expect(pushLevelOf(at(-1), [], now)).toBe("active");
  expect(pushLevelOf(at(5), [quiet], now)).toBe("passive");
  // Later on the same scope, or later on a narrower one, his `interrupt` corrects his `quiet`; a later, broader `quiet`
  // holds over an older, narrower `interrupt`.
  expect(pushLevelOf(at(5), [quiet, interrupt], now)).toBe("time-sensitive");
  expect(
    pushLevelOf(at(5), [quiet, { ...interrupt, effect: onVisa }], now)
  ).toBe("time-sensitive");
  expect(
    pushLevelOf(
      at(5),
      [
        { at: quiet.at, effect: onVisa },
        { ...quiet, at: interrupt.at },
      ],
      now
    )
  ).toBe("passive");
  expect(pushLevelOf(at(5), [interrupt], now)).toBe("time-sensitive");
  expect(pushLevelOf({ deadline: null }, [], now)).toBe("active");
  // His `urgentWithinHours`: 6 breaks through sooner; 0 never by deadline alone, his `interrupt` still does.
  expect(pushLevelOf(at(5), [], now, 6)).toBe("time-sensitive");
  expect(pushLevelOf(at(2), [], now, 0)).toBe("active");
  expect(pushLevelOf(at(2), [interrupt], now, 0)).toBe("time-sensitive");
});

test("a card that left the inbox (answered, withdrawn, lapsed) is removed from his phone; nothing changed is nothing", async () => {
  open = cards(3);
  await pushNewRequestsForOwner();
  open = cards(2);
  await pushNewRequestsForOwner();
  await pushNewRequestsForOwner();
  expect(push.mock.calls).toEqual([
    [{ kind: "requestsForOwner.removed", removed: [card(3).pushId] }],
  ]);
});

test("a card gone for 31 days is new when it returns", async () => {
  open = cards(2);
  await pushNewRequestsForOwner();
  open = cards(1);
  await pushNewRequestsForOwner(later(31));
  open = cards(2);
  await pushNewRequestsForOwner(later(32));
  expect(push.mock.calls.at(-1)?.[0]).toMatchObject({
    kind: "requestForOwner.new",
    pushId: card(2).pushId,
  });
});

test("what goes out holds no ref, title or question", async () => {
  open = cards(1);
  await pushNewRequestsForOwner();
  open = cards(2);
  await pushNewRequestsForOwner();
  const sent = JSON.stringify(push.mock.calls);
  for (const secret of ["dec_", "Pay Kit", "It is due", "planner"]) {
    expect(sent).not.toContain(secret);
  }
});

const ask = () =>
  submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: later(2).toISOString(),
    options: [
      { id: "yes", label: "Pay Kit" },
      { id: "no", label: "Wait" },
    ],
    question: "Pay Kit's invoice?",
    title: "It is due.",
  });
let held: ReturnType<typeof spyOn<typeof memoryLock, "isLocked">>;
beforeEach(() => {
  held = spyOn(memoryLock, "isLocked").mockReturnValue(false);
});
afterEach(() => {
  held.mockRestore();
});
/** The watcher's state is the process's: a look while a run holds the lock notes the requests it saw. */
const forget = async () => {
  held.mockReturnValue(true);
  await pushNewRequestsIfChanged();
  held.mockReturnValue(false);
};

test("the watcher's minute reads the inbox (`readRequestsForOwner` decides whether to read it again), never while a run holds the lock", async () => {
  await forget();
  await pushNewRequestsIfChanged();
  held.mockReturnValue(true);
  await pushNewRequestsIfChanged();
  expect(look).toHaveBeenCalledTimes(1);
  held.mockReturnValue(false);
  await pushNewRequestsIfChanged();
  expect(look).toHaveBeenCalledTimes(2);
});

test("while a run holds the lock a new request still pushes, from its own lines and without a look", async () => {
  open = cards(2);
  await pushNewRequestsForOwner();
  await forget();
  held.mockReturnValue(true);
  const { id } = await ask();
  await pushNewRequestsIfChanged();
  expect(look).toHaveBeenCalledTimes(1);
  expect(push.mock.calls).toEqual([
    [
      {
        kind: "requestForOwner.new",
        level: "active",
        pushId: pushIdOf(id),
      },
    ],
  ]);
  // The lock is released with the request open: the full look finds it seen, and pushes nothing more.
  open = [
    ...cards(2),
    {
      group: "agent question",
      kind: "agent question",
      pushId: pushIdOf(id),
    },
  ] as checks.InboxRequestForOwner[];
  held.mockReturnValue(false);
  await pushNewRequestsIfChanged();
  expect(push).toHaveBeenCalledTimes(1);
});

test("push-locked-deleted: while a run holds the lock, a card he deleted never pushes from its own lines (DRAFT_READERS.push)", async () => {
  open = cards(2);
  await pushNewRequestsForOwner();
  await forget();
  held.mockReturnValue(true);
  const { id } = await ask();
  const gone = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set([id]),
  });
  try {
    await pushNewRequestsIfChanged();
  } finally {
    gone.mockRestore();
  }
  expect(push).not.toHaveBeenCalled();
});

// typed-card-never-pushes: his typed card is delivered silently in its ask's own append, so a push read between that write
// and any later line (the watcher's, the lock held or not) never sees it undelivered, and no default reader sees it at all.
test("typed-card-never-pushes: his typed card is asked and silently delivered in one append, and nothing pushes it", async () => {
  open = cards(2);
  await pushNewRequestsForOwner();
  await forget();
  held.mockReturnValue(true);
  using append = spyOn(jsonl, "appendJsonl");
  const now = clock();
  const draft = { channel: "whatsapp", text: "On my way", to: "Mai" };
  const { id } = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf({ draft, name: "Mai Tran" }, now),
    now,
    () =>
      Promise.resolve({ ...draft, chat: "166@s.whatsapp.net", to: "Mai Tran" }),
    { seenUpTo: cursorAt(now), typed: true }
  );
  expect(append).toHaveBeenCalledTimes(1);
  expect(
    (
      (append.mock.calls[0]?.[2] ?? []) as { kind: string; silent?: true }[]
    ).map((l) => [l.kind, l.silent])
  ).toEqual([
    ["asked", undefined],
    ["delivered", true],
  ]);
  await pushNewRequestsIfChanged();
  held.mockReturnValue(false);
  await pushNewRequestsIfChanged();
  expect(push).not.toHaveBeenCalled();
  // Every default reader (Ask Life's prompt, read_life_conversation, his inbox, the push) reads `agentQuestionsNow` as is.
  expect(agentQuestionsNow().map((d) => d.id)).not.toContain(id);
  expect(
    agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }).find(
      (d) => d.id === id
    )
  ).toMatchObject({ origin: "typed", state: "open" });
});

test("a look while a run holds the lock removes nothing and keeps what the last whole look saw open", async () => {
  open = cards(3);
  await pushNewRequestsIfChanged();
  held.mockReturnValue(true);
  await ask();
  await pushNewRequestsIfChanged();
  expect(push.mock.calls.flat()).not.toContainEqual(
    expect.objectContaining({ removed: expect.anything() })
  );
  held.mockReturnValue(false);
  open = cards(2);
  await pushNewRequestsIfChanged();
  expect(push.mock.calls).toContainEqual([
    { kind: "requestsForOwner.removed", removed: [card(3).pushId] },
  ]);
});

/** Deliver the changed file through the real trigger and finish its debounce before any fallback can run. */
const triggerPush = async (
  file: string,
  change: () => void | Promise<void>
): Promise<number> => {
  jest.useFakeTimers();
  const watch = scriptedWatch();
  let pending: Promise<void> | undefined;
  const stop = onFileChange({
    debounceMs: 50,
    fallbackMs: 60_000,
    job: "watch.requests_for_owner",
    ...OWNER_REQUESTS_TRIGGER,
    run: (): Promise<void> => {
      pending = pushNewRequestsIfChanged();
      return pending;
    },
  });
  try {
    await pending;
    push.mockClear();
    await change();
    const before = push.mock.calls.length;
    if (
      dirname(file) === OWNER_REQUESTS_TRIGGER.dir &&
      (await Bun.file(file).exists())
    ) {
      watch.hear(basename(file));
      watch.hear(basename(file));
    }
    jest.advanceTimersByTime(50);
    await pending;
    const delivered = push.mock.calls.length - before;
    jest.advanceTimersByTime(200);
    await pending;
    return delivered;
  } finally {
    stop();
    jest.useRealTimers();
    watch.restore();
  }
};

test("a new request line pushes at once through its trigger, once", async () => {
  open = cards(1);
  const delivered = await triggerPush(
    OWNER_REQUESTS,
    async (): Promise<void> => {
      open = cards(2);
      await submitOwnerRequest("owner", {
        context: "A made-up reason to ask.",
        deadline: later(1).toISOString(),
        options: [
          { id: "yes", label: "Send it" },
          { id: "no", label: "Not now" },
        ],
        question: "Send Kit the quote?",
        title: "He asked for it.",
      });
    }
  );
  expect(delivered).toBe(1);
  expect(push.mock.calls).toStrictEqual([[alone(2)]]);
});

test("an agent's card pushes once the gate delivered it, never before, and never when delivered silent", async () => {
  open = cards(1);
  await pushNewRequestsForOwner();
  const asked = (n: number) =>
    submitOwnerRequest("agent_service", {
      agent: "agt_1",
      ask: `Pay invoice ${n}`,
      context: "A made-up reason to ask.",
      deadline: later(2).toISOString(),
      options: [
        { id: "yes", label: "Pay it" },
        { id: "no", label: "Wait" },
      ],
      question: `Pay invoice ${n}?`,
      recommended: "yes",
      title: "It is due.",
    });
  const [a, b] = [await asked(1), await asked(2)];
  const shown = (id: string) =>
    ({
      ...card(9),
      pushId: pushIdOf(id),
      ref: id,
    }) as checks.InboxRequestForOwner;
  open = [...cards(1), shown(a.id), shown(b.id)];
  await pushNewRequestsForOwner();
  expect(push).not.toHaveBeenCalled();
  recordDelivered(a.id, { verdict: "deliver" });
  recordDelivered(b.id, { silent: true, verdict: "deliver" });
  await pushNewRequestsForOwner();
  expect(
    push.mock.calls.map(([p]) => ("pushId" in p ? p.pushId : null))
  ).toEqual([pushIdOf(a.id)]);
});

/** A delivered draft card into the made-up climbing group, as the gate leaves it: not silent. */
async function deliveredDraftCard() {
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_1",
      context: "A made-up reason to ask.",
      deadline: later(2).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "See you at seven",
        to: "Climbing group",
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this to the group?",
      title: "Reply to the group",
    },
    clock(),
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat: "120363@g.us",
        styleDigest: "none",
        text: "See you at seven",
        to: "Climbing group",
      })
  );
  recordDelivered(id, { verdict: "deliver" });
  return id;
}

/** `id` as the inbox shows it, beside `cards(1)`. */
const shownWith = (id: string): checks.InboxRequestForOwner[] => [
  ...cards(1),
  { ...card(9), pushId: pushIdOf(id), ref: id },
];

test("push-edited-removes-once: his hand edit of a pushed card removes its notification once, best effort, and never pushes it again", async () => {
  open = cards(1);
  await pushNewRequestsForOwner();
  const id = await deliveredDraftCard();
  open = shownWith(id);
  await pushNewRequestsForOwner();
  expect(push.mock.calls.map(([p]) => p.kind)).toEqual(["requestForOwner.new"]);
  push.mockClear();
  await editDraftByHand(id, { bubbles: [{ i: 0, text: "See you at eight" }] });
  await pushNewRequestsForOwner();
  await pushNewRequestsForOwner();
  expect(push.mock.calls).toEqual([
    [{ kind: "requestsForOwner.removed", removed: [pushIdOf(id)] }],
  ]);
});

test("push-edited-before-first-push: a card he edited before its first push tick is never pushed, and nothing is removed that was never shown", async () => {
  open = cards(1);
  await pushNewRequestsForOwner();
  push.mockClear();
  const id = await deliveredDraftCard();
  await editDraftByHand(id, { bubbles: [{ i: 0, text: "See you at eight" }] });
  open = shownWith(id);
  await pushNewRequestsForOwner();
  await pushNewRequestsForOwner();
  expect(push.mock.calls).toEqual([]);
});

/** His Later on card `id` until an hour from now. */
const putOff = (id: string) =>
  appendFileSync(
    CORRECTIONS,
    `${JSON.stringify({ at: clock().toISOString(), kind: "deferred", ref: id, schemaVersion: 1, until: new Date(clock().getTime() + HOUR).toISOString() })}\n`
  );

test("push-later-goes: a card he put off leaves his phone at the next look and is never pushed while put off, as on his screens (DRAFT_READERS.push)", async () => {
  open = cards(1);
  await pushNewRequestsForOwner();
  const id = await deliveredDraftCard();
  open = shownWith(id);
  await pushNewRequestsForOwner();
  expect(push.mock.calls.map(([p]) => p.kind)).toEqual(["requestForOwner.new"]);
  push.mockClear();
  putOff(id);
  await pushNewRequestsForOwner();
  await pushNewRequestsForOwner();
  expect(push.mock.calls).toEqual([
    [{ kind: "requestsForOwner.removed", removed: [pushIdOf(id)] }],
  ]);
});

test("push-later-never: a card he put off before its first look is never pushed while put off", async () => {
  open = cards(1);
  await pushNewRequestsForOwner();
  push.mockClear();
  const id = await deliveredDraftCard();
  putOff(id);
  open = shownWith(id);
  await pushNewRequestsForOwner();
  await pushNewRequestsForOwner();
  expect(push.mock.calls).toEqual([]);
});

test('a project\'s "never push" reaches the push of a card on a matter of that project (one reader with the gate and the card door)', async () => {
  open = cards(1);
  await pushNewRequestsForOwner();
  const now = clock().toISOString();
  seedMatterEvents([
    {
      at: now,
      goal: "The made-up deposit is returned",
      id: "matter_00000000c701",
      matterKey: "matter_00000000c701",
      primary: { at: now, ref: "msg:gmail|c701" },
      projects: ["made-up-flat"],
      title: "Deposit",
    },
  ]);
  appendOwnerInstruction({
    effect: "quiet",
    said: "never push me about the flat",
    scope: "project:made-up-flat",
    text: "Never push about the flat.",
  });
  open = [
    ...cards(1),
    {
      ...card(7),
      matter: { id: "matter_00000000c701" },
    } as checks.InboxRequestForOwner,
  ];
  await pushNewRequestsForOwner();
  expect(push.mock.calls.map(([p]) => p)).toEqual([
    { kind: "requestForOwner.new", level: "passive", pushId: card(7).pushId },
  ]);
});

// Regression case `guessed-person-gone-at-once`: his word naming a guessed person (a same-person correction, through
// Ask Life) settled its card, but his phone kept showing it until the minute's look.
test("his correction that settles a card removes it from his phone at once, through the same trigger", async () => {
  open = cards(2, "person");
  const delivered = await triggerPush(CORRECTIONS, (): void => {
    open = cards(1, "person");
    appendFileSync(
      CORRECTIONS,
      `${JSON.stringify({ at: clock().toISOString(), from: "person:inf_kit", kind: "same-person", schemaVersion: 1, to: "person:kit" })}\n`
    );
  });
  expect(delivered).toBe(1);
  expect(push.mock.calls).toEqual([
    [{ kind: "requestsForOwner.removed", removed: [card(2).pushId] }],
  ]);
});

const chatCard = (chat: string) =>
  submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      context: "A made-up reason to ask.",
      deadline: later(2).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Friday works",
        to: "Kit",
      },
      onSilence: "wait",
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Send Kit the message?",
      title: "Ask Kit",
    },
    undefined,
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat,
        styleDigest: "none",
        text: "Friday works",
        to: "Kit",
      })
  );
const marked = (
  chats: Record<string, { notify?: "quiet" | "off"; mutedUntil?: string }>
) =>
  files.writeJson(CHAT_MARKS, {
    changed: [],
    chats,
    people: {},
    seq: 1,
    sources: {},
  });

// draft-ready-off-for-muted-chat: an agent's draft into a chat he set to `off` (or muted in Life) stays in his inbox and
// never pushes; a `quiet` chat's pushes passive. Both card paths: the whole look and, while a run holds the lock, the
// requests’ own lines.
for (const lock of ["free", "held"] as const) {
  test(`draft-ready-off-for-muted-chat: off and muted chats push nothing, a quiet one passive (lock ${lock})`, async () => {
    rmSync(CHAT_MARKS, { force: true });
    open = cards(1);
    await pushNewRequestsForOwner();
    await forget();
    marked({
      "chat:whatsapp|155@s.whatsapp.net": { notify: "off" },
      "chat:whatsapp|156@s.whatsapp.net": { mutedUntil: "always" },
      "chat:whatsapp|157@s.whatsapp.net": { notify: "quiet" },
    });
    const asked: string[] = [];
    for (const chat of ["155", "156", "157", "158"]) {
      const { id } = await chatCard(`${chat}@s.whatsapp.net`);
      recordDelivered(id, { verdict: "deliver" });
      asked.push(id);
    }
    held.mockReturnValue(lock === "held");
    open = [
      ...cards(1),
      ...asked.map(
        (id, i) =>
          ({
            ...card(20 + i),
            draft: {
              channel: "whatsapp",
              chat: `${155 + i}@s.whatsapp.net`,
              text: "Friday works",
              to: "Kit",
            },
            pushId: pushIdOf(id),
            ref: id,
          }) as checks.InboxRequestForOwner
      ),
    ];
    try {
      await pushNewRequestsIfChanged();
    } finally {
      rmSync(CHAT_MARKS, { force: true });
    }
    expect(push.mock.calls.map(([p]) => p)).toEqual([
      {
        kind: "requestForOwner.new",
        level: "passive",
        pushId: pushIdOf(asked[2] ?? ""),
      },
      {
        kind: "requestForOwner.new",
        level: "active",
        pushId: pushIdOf(asked[3] ?? ""),
      },
    ]);
  });
}

test("pushLevelOf: a deadline within his hours beats a quiet chat, a quiet chat beats his interrupt", () => {
  const now = clock();
  const soon = { deadline: new Date(now.getTime() + 3_600_000).toISOString() };
  const interrupt = {
    at: now.toISOString(),
    effect: { about: "matter:visa", kind: "interrupt" },
  } as const;
  expect(pushLevelOf({ ...soon, notify: "quiet" }, [], now)).toBe(
    "time-sensitive"
  );
  expect(
    pushLevelOf({ deadline: null, notify: "quiet" }, [interrupt], now)
  ).toBe("passive");
  expect(pushLevelOf({ deadline: null, notify: "on" }, [interrupt], now)).toBe(
    "time-sensitive"
  );
});

const ONE_MIN_MS = 60_000;
const TWO_MIN_MS = 120_000;
const THREE_MIN_MS = 180_000;
const FOUR_MIN_MS = 240_000;
const THIRD_CARD = 3;

describe("card removal bounded retry", (): void => {
  test("failed card removals retry idempotently on the next whole look, drop if reopened, and expire after a day", async (): Promise<void> => {
    const start: Date = new Date("2026-12-17T08:00:00.000Z");
    open = [card(1), card(2), card(THIRD_CARD)];
    await pushNewRequestsForOwner(start);
    push.mockClear();

    // Cards 2 and 3 leave, but the removal push fails.
    push.mockResolvedValueOnce(false);
    open = [card(1)];
    await pushNewRequestsForOwner(new Date(start.getTime() + ONE_MIN_MS));
    expect(push.mock.calls.map(([p]) => p)).toStrictEqual([
      {
        kind: "requestsForOwner.removed",
        removed: [card(2).pushId, card(THIRD_CARD).pushId],
      },
    ]);

    // Card 2 reopens before retry; card 3 stays gone. Retry is deduplicated and removes only card 3, then stops.
    push.mockClear();
    push.mockResolvedValueOnce(true);
    open = [card(1), card(2)];
    await pushNewRequestsForOwner(new Date(start.getTime() + TWO_MIN_MS));
    expect(push.mock.calls.map(([p]) => p)).toStrictEqual([
      { kind: "requestsForOwner.removed", removed: [card(THIRD_CARD).pushId] },
    ]);

    push.mockClear();
    await pushNewRequestsForOwner(new Date(start.getTime() + THREE_MIN_MS));
    expect(push).not.toHaveBeenCalled();

    // Card 1 leaves and its removal fails; past 24 hours it expires instead of retrying forever.
    push.mockResolvedValue(false);
    open = [card(2)];
    const removedAt: Date = new Date(start.getTime() + FOUR_MIN_MS);
    await pushNewRequestsForOwner(removedAt);
    expect(push).toHaveBeenCalledTimes(1);

    push.mockClear();
    push.mockResolvedValue(true);
    await pushNewRequestsForOwner(new Date(removedAt.getTime() + DAY));
    expect(push).not.toHaveBeenCalled();
  });
});
