import { expect, test } from "bun:test";

import { Settings } from "../../core/settings";
import { SETUP_STEPS } from "../../wire/settings/setup-step-catalog";
import {
  GOOGLE_UNCHECKED_WHY,
  googleProblemOf,
  integrationHealthOf,
} from "../integrations/integration-health";
import { macStepStatusOf } from "../setup/mac-steps";
import type { SetupStepFact } from "../setup/shared-setup-facts";
import { backupStepOf } from "../setup/shared-setup-facts";
import type { SetupStepFacts } from "./setup-steps";
import {
  aiStepOf,
  computerScreenStepOf,
  fullDiskAccessStepOf,
  googleStepOf,
  howFarBackStepOf,
  messagingStepOf,
  pendantStepsOf,
  setupStepsOf,
} from "./setup-steps";

// The setup steps: a stop is never told from a first try by guessing, and what couldn't be read is never "not set up".

const NOW = new Date("2026-12-23T10:00:00Z");
const NONE = { opened: new Set<string>(), skipped: [] };
const only = (
  facts: SetupStepFacts,
  more: Partial<Parameters<typeof setupStepsOf>[1]> = {}
) => setupStepsOf(facts, { ...NONE, ...more })[0];
const needed: SetupStepFact = { reason: "Sign in.", state: "needed" };

test("setup-steps-order: the list keeps the catalog's order and leaves out what this computer hasn't", () => {
  const list = setupStepsOf(
    { ai: needed, google: needed, power: needed },
    NONE
  );
  expect(list.map((s) => s.id)).toEqual(["ai", "power", "google"]);
  expect(SETUP_STEPS.filter((s) => !s.isSkippable).map((s) => s.id)).toEqual([
    "ai",
  ]);
});

test("setup-steps-skip: a skipped step carries its Undo, a done one stays done, and the memory's AI can't be skipped", () => {
  const skipped = ["google", "ai", "retired_step"];
  expect(only({ google: needed }, { skipped })).toMatchObject({
    state: "skipped",
    undo: { key: "setupSkipped", value: ["ai", "retired_step"] },
  });
  expect(only({ google: needed }, { skipped: ["google"] })?.undo?.value).toBe(
    null
  );
  expect(
    only({ google: { isTested: true, state: "done" } }, { skipped })?.state
  ).toBe("done");
  expect(only({ ai: needed }, { skipped })?.state).toBe("needed");
});

test("setup-steps-skip-broken: what worked and stopped is said, though he skipped it before", () => {
  const broken: SetupStepFact = { reason: "Signed out.", state: "broken" };
  expect(only({ google: broken }, { skipped: ["google"] })).toMatchObject({
    reason: "Signed out.",
    state: "broken",
  });
});

test("setup-steps-waiting: a step open at the computer waits there; one that finished doesn't", () => {
  const opened = new Set(["google", "ai"]);
  expect(only({ google: needed }, { opened })?.state).toBe("waiting");
  expect(
    only({ google: { isTested: true, state: "done" } }, { opened })?.state
  ).toBe("done");
});

test("setup-steps-google: stopped only when an account it had stopped; unread is unknown; off is never broken", () => {
  const why = "Sign in with Google.";
  const waiting = { state: "waiting_on_user", why } as const;
  expect(googleStepOf({ state: "working" }, [], true).state).toBe("done");
  expect(googleStepOf(waiting, [], false)).toEqual({
    reason: why,
    state: "needed",
  });
  expect(googleStepOf(waiting, [{ valid: false }], false).state).toBe("broken");
  expect(googleStepOf(waiting, [], true).state).toBe("unknown");
  expect(googleStepOf({ ...waiting, isUnread: true }, [], false).state).toBe(
    "unknown"
  );
  expect(googleStepOf({ state: "off" }, [{ valid: false }], false).state).toBe(
    "needed"
  );
});

test("setup-steps-ai: set is not tested; offline or an unread balance is unknown, not missing", () => {
  const signIn = { done: false, kind: "sign_in", with: "claude" } as const;
  expect(aiStepOf({ requirements: [], state: "off" }, true).state).toBe(
    "needed"
  );
  expect(aiStepOf(undefined).state).toBe("unknown");
  expect(aiStepOf({ requirements: [], state: "working" })).toEqual({
    isTested: false,
    state: "done",
  });
  expect(
    aiStepOf({ requirements: [signIn], state: "waiting_on_user" }).state
  ).toBe("needed");
  expect(aiStepOf({ requirements: [], state: "broken" }).state).toBe("unknown");
  // The key it had is refused.
  expect(
    aiStepOf({ requirements: [signIn], state: "broken", why: "Refused." })
  ).toEqual({ reason: "Refused.", state: "broken" });
  expect(
    aiStepOf({
      requirements: [{ ...signIn, isUnread: true }],
      state: "waiting_on_user",
    }).state
  ).toBe("unknown");
});

test("setup-steps-ai: prior success distinguishes lost access from first setup", () => {
  const signIn = { done: false, kind: "sign_in", with: "codex" } as const;
  const waiting = {
    requirements: [signIn],
    state: "waiting_on_user" as const,
    why: "Sign in.",
  };
  expect(aiStepOf(waiting).state).toBe("needed");
  expect(aiStepOf(waiting, false, true)).toEqual({
    reason: waiting.why,
    state: "broken",
  });
  const after = (ai: Parameters<typeof aiStepOf>[0]) =>
    aiStepOf(ai, false, true).state;
  const key = {
    done: false,
    kind: "key",
    name: "key",
    opens: "https://example.com",
  } as const;
  expect(after({ ...waiting, requirements: [key] })).toBe("broken");
  expect(after({ requirements: [], state: "working" })).toBe("done");
  expect(aiStepOf(waiting, true, true).state).toBe("needed");
  expect(after(undefined)).toBe("unknown");
  expect(after({ ...waiting, isUnread: true })).toBe("unknown");
  expect(after({ state: "broken", requirements: [] })).toBe("unknown");
  expect(
    after({ ...waiting, requirements: [{ ...signIn, isUnread: true }] })
  ).toBe("unknown");
  expect(
    after({
      ...waiting,
      requirements: [{ done: false, kind: "install", what: "codex" }, signIn],
    })
  ).toBe("needed");
  expect(
    after({
      ...waiting,
      requirements: [{ done: false, kind: "credits", with: "openrouter" }],
    })
  ).toBe("needed");
});

test("setup-steps-messaging: one app that works is enough; a first sign-in is not a stop", () => {
  const off = { bridgeLinked: false, state: "off" } as const;
  const asks = {
    bridgeLinked: false,
    needsSignIn: true,
    state: "waiting_on_user",
  } as const;
  const works = { bridgeLinked: true, state: "working" } as const;
  expect(messagingStepOf([off, asks, works]).state).toBe("done");
  expect(
    messagingStepOf([{ bridgeLinked: true, state: "connecting" }]).state
  ).toBe("working");
  expect(messagingStepOf([off, asks]).state).toBe("needed");
  expect(messagingStepOf([{ ...asks, holds: "12 messages" }]).state).toBe(
    "broken"
  );
  // The first minute after a restart: a bridge that gives no answer yet.
  expect(
    messagingStepOf([{ bridgeLinked: false, state: "broken" }]).state
  ).toBe("unknown");
  expect(messagingStepOf([off]).state).toBe("needed");
  // Turned off on purpose, its bridge still there and signed out.
  expect(
    messagingStepOf([{ ...off, holds: "12 messages", needsSignIn: true }])
  ).toEqual({ state: "needed" });
  expect(
    messagingStepOf([{ ...asks, canReconnectFromPhone: true }])
  ).toMatchObject({ by: "phone" });
  expect(messagingStepOf(undefined).state).toBe("unknown");
});

test("setup-steps-backup: tested once one was made, broken when it stopped, never on a first failure", () => {
  const { backup } = Settings.parse({ backup: { repository: "/made/up" } });
  const okAt = "2026-12-23T03:10:00Z";
  const of = (...a: [boolean, Parameters<typeof backupStepOf>[2]]) =>
    backupStepOf(backup, a[0], a[1], NOW);
  expect(of(true, undefined)).toEqual({ isTested: false, state: "done" });
  expect(of(true, { okAt })).toEqual({ isTested: true, state: "done" });
  expect(of(true, { error: "no space left", okAt })).toEqual({
    problem: "full",
    reason:
      "The disk for your backup is full. Free some space on it: Life tries again by itself.",
    state: "broken",
  });
  // The computer's own disk, before any copy: nothing is said of the backup's.
  expect(of(true, { error: "staging: no space left", okAt })).toEqual({
    problem: "unfinished",
    reason: "The last backup didn’t finish. Life tries again by itself.",
    state: "broken",
  });
  // The copy was made, its check failed: the run's error is the check's own, whatever it says of the disk.
  const check = "restic check --read-data-subset=5%: no such file or directory";
  expect(of(true, { error: check, okAt, verifyError: "x" })).toEqual({
    problem: "unchecked",
    reason: "The last backup was made, but checking it failed.",
    state: "broken",
  });
  expect(
    JSON.stringify(
      of(true, { error: `restic forget --tag: x; ${check}`, okAt })
    )
  ).not.toContain("checking it failed");
  expect(of(true, { okAt: "2026-12-15T03:10:00Z" }).state).toBe("broken");
  expect(of(true, { error: "no such disk" }).state).toBe("needed");
  expect(of(false, { okAt }).state).toBe("broken");
  expect(
    backupStepOf({ repository: "/made/up" }, true, undefined, NOW, true).state
  ).toBe("needed");
  expect(backupStepOf(undefined, false, undefined, NOW).state).toBe("needed");
  expect(
    backupStepOf({ off: true, repository: "/made/up" }, false, { okAt }, NOW)
  ).toEqual({ state: "skipped", undo: { key: "backup", value: true } });
});

test("setup-steps-pendant: the voice steps are there with or without a pendant; a silent voice server is unknown", () => {
  const base = {
    hasBeenHeard: false,
    hasPendant: true,
    isNoPendant: false,
    isTranscriptionSet: true,
    ownerVoice: "needed",
  } as const;
  const voice = {
    owner_voice: { state: "needed" },
    transcription: { isTested: false, state: "done" },
  } as const;
  expect(pendantStepsOf(base)).toEqual({
    ...voice,
    pendant: { isTested: false, state: "done" },
  });
  expect(pendantStepsOf({ ...base, hasPendant: false })).toEqual({
    ...voice,
    pendant: { state: "needed" },
  });
  expect(pendantStepsOf({ ...base, hasPendant: undefined })).toEqual({
    ...voice,
    pendant: { state: "unknown" },
  });
  // A computer with no speech of its own runs no voice server until it is set up: no "unknown" that never ends.
  const unset = {
    ...base,
    hasPendant: undefined,
    isTranscriptionSet: false,
  } as const;
  expect(pendantStepsOf({ ...unset, ownerVoice: "down" })).toEqual({
    transcription: { state: "needed" },
  });
  // One that runs and is slow to answer comes back.
  expect(pendantStepsOf({ ...unset, ownerVoice: "unread" })).toEqual({
    owner_voice: { state: "unknown" },
    pendant: { state: "unknown" },
    transcription: { state: "needed" },
  });
  expect(
    pendantStepsOf({
      ...base,
      hasPendant: false,
      isNoPendant: true,
      ownerVoice: "ready",
    })
  ).toEqual({
    pendant: {
      state: "skipped",
      undo: { key: "phone.noPendant", value: false },
    },
    transcription: { isTested: false, state: "done" },
  });
  // A held pendant beats an earlier "I don't use one" choice.
  expect(
    pendantStepsOf({
      ...base,
      hasPendant: true,
      isNoPendant: true,
      ownerVoice: "ready",
    })
  ).toEqual({
    owner_voice: { isTested: true, state: "done" },
    pendant: { isTested: false, state: "done" },
    transcription: { isTested: false, state: "done" },
  });
  for (const ownerVoice of ["unread", "busy", "retry", "down"] as const) {
    expect(pendantStepsOf({ ...base, ownerVoice }).owner_voice?.state).toBe(
      "unknown"
    );
  }
  // Without a pendant too: his iPhone or computer hears him.
  expect(
    pendantStepsOf({ ...unset, isNoPendant: true, ownerVoice: "down" })
  ).toEqual({
    pendant: {
      state: "skipped",
      undo: { key: "phone.noPendant", value: false },
    },
    transcription: { state: "needed" },
  });
  // Cloud speech, or Speaker recognition off: it never will be known, so it is no step.
  expect(pendantStepsOf({ ...base, ownerVoice: "unavailable" })).toEqual({
    pendant: { isTested: false, state: "done" },
    transcription: { isTested: false, state: "done" },
  });
});

test("setup-steps-how-far-back: done once a day is picked or memory already holds days before today; today alone stays needed; unread stays unknown", () => {
  const today = "2026-12-24";
  expect(howFarBackStepOf(undefined, null, today).state).toBe("needed");
  expect(howFarBackStepOf(undefined, today, today).state).toBe("needed");
  expect(howFarBackStepOf(undefined, "2026-12-23", today)).toEqual({
    isTested: true,
    state: "done",
  });
  expect(howFarBackStepOf(undefined, undefined, today).state).toBe("unknown");
  expect(howFarBackStepOf("2026-01-02", null, today)).toEqual({
    isTested: false,
    state: "done",
  });
});

test("setup-steps-google-offline: no network says nothing of his sign-in", () => {
  const refused = { address: "a@example.com", valid: false };
  const offline = { ...refused, isUnchecked: true } as const;
  const problem = googleProblemOf([offline], []);
  const health = integrationHealthOf({
    kind: "google",
    ...problem,
    on: true,
    requirements: [],
  });
  expect(health).toMatchObject({
    isUnread: true,
    state: "connecting",
    why: GOOGLE_UNCHECKED_WHY,
    word: "not checked",
  });
  // Neither the Mac step nor either setup window asks him to sign in again.
  expect(macStepStatusOf(health)).toBe("unknown");
  expect(googleStepOf(health, [offline], false).state).toBe("unknown");
  expect(googleProblemOf([refused], []).missing).toContain(
    "Sign in with Google again"
  );
});

test("setup-steps-google-mixed: a missing permission beside an account that couldn't be tried is no stop", () => {
  expect(
    googleStepOf(
      { state: "waiting_on_user", why: "Tick every box." },
      [{ valid: true }, { isUnchecked: true, valid: false }],
      false
    ).state
  ).toBe("needed");
});

test("setup-steps-disk: lost access overrides a skip only for a local store that needs it", () => {
  const current = Settings.parse({ sources: ["imessage"] });
  const reads = {
    fullDiskAccess: "missing" as const,
    storeAbsent: new Map([["imessage", false]]),
  };
  const skipped = ["full_disk_access"];
  const stateOf = (step: SetupStepFact) =>
    only({ full_disk_access: step }, { skipped })?.state;
  expect(stateOf(fullDiskAccessStepOf(current, reads, false))).toBe("skipped");
  expect(stateOf(fullDiskAccessStepOf(current, reads, true))).toBe("broken");
  expect(
    stateOf(
      fullDiskAccessStepOf(current, { ...reads, fullDiskAccess: "done" }, true)
    )
  ).toBe("done");
  expect(fullDiskAccessStepOf(current, undefined, true).state).toBe("unknown");
  const unread = { ...reads, fullDiskAccess: undefined };
  expect(fullDiskAccessStepOf(current, unread, true).state).toBe("unknown");
  expect(stateOf(fullDiskAccessStepOf(current, unread, true))).toBe("skipped");
  const off = Settings.parse({ sources: [] });
  expect(fullDiskAccessStepOf(off, reads, true).state).toBe("done");
  reads.storeAbsent.set("imessage", true);
  expect(fullDiskAccessStepOf(current, reads, true).state).toBe("done");
  const local = Settings.parse({ sources: ["imessage", "photos"] });
  expect(fullDiskAccessStepOf(local, reads, true).state).toBe("broken");
});

test("setup-steps-screen: missing Screen Recording overrides an old skip only after success", () => {
  const local = {
    asksFullDiskAccess: true,
    hasWorked: true,
    screen: { remembersWords: true },
    screenRecording: "missing" as const,
  };
  const stateOf = (facts: Parameters<typeof computerScreenStepOf>[0]) =>
    only(
      { computer_screen: computerScreenStepOf(facts) },
      { skipped: ["computer_screen"] }
    )?.state;
  expect(stateOf({ ...local, hasWorked: false })).toBe("skipped");
  expect(stateOf(local)).toBe("broken");
  expect(stateOf({ ...local, screenRecording: "done" })).toBe("done");
  const pc = { ...local, asksFullDiskAccess: false };
  expect(stateOf({ ...pc, ocrStatus: { ok: false } })).toBe("broken");
  expect(stateOf({ ...pc, ocrStatus: { ok: true } })).toBe("done");
  expect(computerScreenStepOf(pc).state).toBe("unknown");
  expect(stateOf({ ...local, screen: { remembersWords: false } })).toBe(
    "skipped"
  );
  expect(
    stateOf({ ...local, screen: { remembersWords: true, source: "satellite" } })
  ).toBe("skipped");
  for (const screenRecording of ["refused", "restricted"] as const) {
    expect(stateOf({ ...local, screenRecording })).toBe("skipped");
  }
  expect(
    computerScreenStepOf({ ...local, screenRecording: undefined }).state
  ).toBe("unknown");
});

test("setup-steps-computer-screen: counts either screen use, Mac Screen Recording, and Windows OCR", () => {
  // None enabled -> needed.
  expect(
    computerScreenStepOf({
      asksFullDiskAccess: true,
      screenRecording: "done",
    }).state
  ).toBe("needed");

  // Mac: screen memory enabled while phone screen control stays off -> done once Screen Recording is granted.
  expect(
    computerScreenStepOf({
      asksFullDiskAccess: true,
      host: { screenOnPhone: false },
      screen: { remembersWords: true },
      screenRecording: "done",
    })
  ).toEqual({ isTested: true, state: "done" });
  expect(
    computerScreenStepOf({
      asksFullDiskAccess: true,
      screen: { remembersWords: true },
      screenRecording: "missing",
    })
  ).toEqual({ reason: "Your Mac hasn’t allowed it yet.", state: "needed" });
  expect(
    computerScreenStepOf({
      asksFullDiskAccess: true,
      host: { screenOnPhone: true },
      screenRecording: undefined,
    }).state
  ).toBe("unknown");

  // Windows: screen memory requires OCR language pack; other uses don't.
  expect(
    computerScreenStepOf({
      asksFullDiskAccess: false,
      ocrStatus: { language: "en-US", ok: false },
      screen: { remembersWords: true },
    })
  ).toEqual({
    reason: "Windows needs the OCR language pack to remember your screen.",
    state: "needed",
  });
  expect(
    computerScreenStepOf({
      asksFullDiskAccess: false,
      ocrStatus: { language: "en-US", ok: true },
      screen: { remembersWords: true },
    })
  ).toEqual({ isTested: true, state: "done" });
  expect(
    computerScreenStepOf({
      asksFullDiskAccess: false,
      host: { screenOnPhone: true },
      ocrStatus: { ok: false },
    })
  ).toEqual({ isTested: true, state: "done" });
});
