import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  encodeStoredFailure,
  formatLocalReset,
  isInterrupted,
  isProviderFailure,
  MainSessionAsk,
  parseStoredFailure,
  PHONE_CHANGE_KEYS,
  PHONE_CHANGE_VALUES,
  presentThreadFailure,
  presentWorkerLimitFailure,
  PROVIDER_FAILURE,
  usageWindowLabelOf,
} from "./main-session-wire";

// His ask's wire: what changed on his phone and when he wrote go only with his words, from closed lists. Made-up words.

test("phone changes and when he wrote go only with his words, from closed lists, one per key at most", () => {
  const at = "2026-03-02T09:12:00Z";
  const words = "Where was I?";
  const ok = (input: unknown) => MainSessionAsk.safeParse(input).success;
  expect(
    ok({
      phoneChanges: [
        { at, key: "location", value: "off" },
        { at, key: "opened", value: "diagnostics" },
      ],
      words,
      wroteAt: at,
    })
  ).toBe(true);
  // Never without words: no turn of their own, no presence, no stop or reaction carries them.
  expect(ok({ phoneChanges: [{ at, key: "location", value: "off" }] })).toBe(
    false
  );
  expect(ok({ wroteAt: at })).toBe(false);
  expect(ok({ stop: true, wroteAt: at })).toBe(false);
  // A Stop of a named ask says when he tapped it: a question's key is used again by his next tap.
  expect(ok({ key: "k", stop: true, wroteAt: at })).toBe(true);
  // Keys and values from their lists only: no free text reaches the prompt. A change it doesn't name (an older
  // phone's setting, a newer phone's key) is dropped, never his ask.
  const kept = (phoneChanges: unknown[]) =>
    MainSessionAsk.parse({ phoneChanges, words }).phoneChanges;
  expect(kept([{ at, key: "location", value: "go to Lisbon" }])).toEqual([]);
  expect(
    kept([
      { at, key: "appearance", value: "dark" },
      { at, key: "location", value: "off" },
    ])
  ).toEqual([{ at, key: "location", value: "off" }]);
  expect(kept([{ at, key: "location", value: "off", x: 1 }])).toEqual([]);
  expect(
    ok({
      phoneChanges: Array.from({ length: 21 }, () => ({
        at,
        key: "opened",
        value: "settings",
      })),
      words,
    })
  ).toBe(false);
  expect(ok({ words, wroteAt: "yesterday" })).toBe(false);
  // The phone's lists are these: a value it sends that the wire refuses would fail his ask.
  const swift = readFileSync(
    join(
      import.meta.dir,
      "../../../ios/LifeWire/Sources/LifeWire/Thread/MainSessionWire.swift"
    ),
    "utf8"
  );
  const listOf = (name: string) =>
    [
      ...(
        new RegExp(`enum ${name}: String[^}]*`).exec(swift)?.[0] ?? ""
      ).matchAll(/[=] "([^"]+)"/g),
    ].map((m) => m[1]);
  expect(listOf("Key")).toEqual([...PHONE_CHANGE_KEYS]);
  expect(listOf("Value")).toEqual([...PHONE_CHANGE_VALUES]);
});

test("provider usage limits format local reset day/time across midnight and distinguish verified plan vs unknown throttle", () => {
  const now = new Date("2026-12-21T22:30:00Z"); // 23:30 Paris, 17:30 New York
  // Crossing midnight in Europe/Paris (23:30 -> 02:15 next day) vs same day in America/New_York (17:30 -> 20:15).
  expect(formatLocalReset("2026-12-22T01:15:00Z", "Europe/Paris", now)).toBe(
    "tomorrow at 02:15"
  );
  expect(
    formatLocalReset("2026-12-22T01:15:00Z", "America/New_York", now)
  ).toBe("today at 20:15");
  expect(formatLocalReset("2026-12-24T08:00:00Z", "Europe/Paris", now)).toBe(
    "Thu, Dec 24 at 09:00"
  );
  expect(formatLocalReset("2027-01-15T08:00:00Z", "Europe/Paris", now)).toBe(
    "Jan 15 at 09:00"
  );

  expect(
    usageWindowLabelOf({
      kind: "session",
      resetsAt: "2026-12-22T01:15:00Z",
      windowDurationMins: 300,
    })
  ).toBe("5-hour limit");
  expect(
    usageWindowLabelOf({ kind: "weekly", resetsAt: "2026-12-24T08:00:00Z" })
  ).toBe("weekly limit");
  expect(
    usageWindowLabelOf({
      kind: "other",
      resetsAt: "2026-12-22T01:15:00Z",
      windowDurationMins: 1440,
    })
  ).toBe("daily limit");
  expect(
    usageWindowLabelOf({
      kind: "other",
      resetsAt: "2026-12-22T01:15:00Z",
      windowDurationMins: 45,
    })
  ).toBe("45-minute limit");

  const verifiedRaw = encodeStoredFailure({
    failure: "usage_limit",
    instanceId: "codex",
    limit: {
      kind: "session",
      resetsAt: "2026-12-22T01:15:00Z",
      windowDurationMins: 300,
    },
    provider: "Codex",
  });
  expect(isInterrupted(verifiedRaw)).toBe(true);
  expect(parseStoredFailure("Codex reached its 5-hour limit")).toBeUndefined();

  const ctxBase = { now, timeZoneOf: () => "Europe/Paris" };
  // Known block with no alternative: holds Continue.
  const blocked = presentThreadFailure(verifiedRaw, {
    ...ctxBase,
    choices: {
      accounts: [
        {
          instanceId: "codex",
          limit: {
            kind: "session",
            resetsAt: "2026-12-22T01:15:00Z",
            windowDurationMins: 300,
          },
        },
      ],
      backup: null,
      instances: [{ driver: "codex", instanceId: "codex", label: "Codex" }],
    },
    currentInstanceId: "codex",
  });
  expect(blocked).toEqual({
    canContinue: false,
    isBlocked: true,
    text: "Codex reached its 5-hour limit until tomorrow at 02:15. Wait for it to reset, or choose a backup in AI accounts on your computer.",
  });
  expect(blocked?.text).not.toMatch(/[—–]/);

  // Available backup unlocks Continue (without promising success), unless backup is also limited or role is overridden.
  const withBackup = {
    ...ctxBase,
    choices: {
      accounts: [
        {
          instanceId: "codex",
          limit: {
            kind: "session" as const,
            resetsAt: "2026-12-22T01:15:00Z",
            windowDurationMins: 300,
          },
        },
        { instanceId: "claudeAgent" },
      ],
      backup: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
      instances: [
        { driver: "codex", instanceId: "codex", label: "Codex" },
        { driver: "claudeAgent", instanceId: "claudeAgent", label: "Claude" },
      ],
    },
    currentInstanceId: "codex",
  };
  expect(presentThreadFailure(verifiedRaw, withBackup)).toEqual({
    canContinue: true,
    isBlocked: false,
    text: "Codex reached its 5-hour limit until tomorrow at 02:15. Continue to try your backup, or wait for it to reset.",
  });
  expect(
    presentThreadFailure(verifiedRaw, { ...withBackup, canSwitchBackup: false })
  ).toMatchObject({ canContinue: false, isBlocked: true });
  expect(
    presentThreadFailure(verifiedRaw, {
      ...withBackup,
      choices: {
        ...withBackup.choices,
        accounts: [
          ...withBackup.choices.accounts.slice(0, 1),
          {
            instanceId: "claudeAgent",
            limit: { kind: "weekly", resetsAt: "2026-12-24T08:00:00Z" },
          },
        ],
      },
    })
  ).toMatchObject({ canContinue: false, isBlocked: true });

  // Recheck on expiry and account change unlocks Continue.
  expect(
    presentThreadFailure(verifiedRaw, {
      ...ctxBase,
      now: new Date("2026-12-22T01:16:00Z"),
    })
  ).toMatchObject({ canContinue: true, isBlocked: false });
  expect(
    presentThreadFailure(verifiedRaw, {
      ...ctxBase,
      currentInstanceId: "claudeAgent",
    })
  ).toMatchObject({ canContinue: true, isBlocked: false });

  // Unknown throttle: names provider without claiming plan exhaustion or window duration.
  const throttleRaw = encodeStoredFailure({
    failure: "usage_limit",
    provider: "Claude",
  });
  const throttle = presentThreadFailure(throttleRaw, ctxBase);
  expect(throttle).toEqual({
    canContinue: true,
    isBlocked: false,
    text: "Claude limited this request. Wait a moment, then continue, or check AI accounts on your computer.",
  });
  expect(throttle?.text).not.toMatch(/plan|hour|weekly/i);

  // Unknown throttle with valid structured resetAt: gives local reset without claiming plan exhaustion.
  const throttleResetRaw = encodeStoredFailure({
    failure: "usage_limit",
    provider: "Codex",
    resetAt: "2026-12-22T01:15:00Z",
  });
  expect(presentThreadFailure(throttleResetRaw, ctxBase)).toEqual({
    canContinue: false,
    isBlocked: true,
    text: "Codex limited this request until tomorrow at 02:15. Try again after that, or check AI accounts on your computer.",
  });
  expect(
    presentThreadFailure(throttleResetRaw, {
      ...ctxBase,
      now: new Date("2026-12-22T01:20:00Z"),
    })
  ).toMatchObject({ canContinue: true, isBlocked: false });

  // Worker failure wording names provider and window/throttle without inviting Continue.
  expect(
    presentWorkerLimitFailure(
      {
        limit: {
          kind: "weekly",
          resetsAt: "2026-12-24T08:00:00Z",
        },
        provider: "Claude",
      },
      ctxBase
    )
  ).toBe(
    "Claude reached its weekly limit until Thu, Dec 24 at 09:00. Wait for it to reset, or choose a backup in AI accounts on your computer."
  );
  expect(presentWorkerLimitFailure({ provider: "Codex" }, ctxBase)).toBe(
    "Codex limited this request. Wait a moment, or check AI accounts on your computer."
  );
});

test("a wake's start goes only with his words, as an instant, and speechStart goes only with wakeStart", () => {
  const at = "2026-12-21T10:00:00.000Z";
  const preRoll = "2026-12-21T09:59:59.500Z";
  expect(
    MainSessionAsk.safeParse({ wakeStart: at, words: "made-up ask" }).success
  ).toBe(true);
  expect(
    MainSessionAsk.safeParse({
      speechStart: preRoll,
      wakeStart: at,
      words: "made-up ask",
    }).success
  ).toBe(true);
  expect(
    MainSessionAsk.safeParse({ speechStart: preRoll, words: "made-up ask" })
      .success
  ).toBe(false);
  expect(MainSessionAsk.safeParse({ wakeStart: at }).success).toBe(false);
  expect(MainSessionAsk.safeParse({ stop: true, wakeStart: at }).success).toBe(
    true
  );
  expect(
    MainSessionAsk.safeParse({ stop: true, wakeStart: at, wroteAt: at }).success
  ).toBe(true);
  // His × on what he said after a send names where that starts.
  expect(
    MainSessionAsk.safeParse({
      speechStart: at,
      stop: true,
      wakeStart: preRoll,
      wroteAt: at,
    }).success
  ).toBe(true);
  expect(
    MainSessionAsk.safeParse({ wakeStart: "soon", words: "made-up ask" })
      .success
  ).toBe(false);
});

test("pre-prompt refusal wire encoding maps every reason to fixed copy, action, and resumability", () => {
  const ctx = {
    now: new Date("2026-12-21T22:30:00Z"),
    timeZoneOf: () => "Europe/Paris",
  };
  const cases = [
    {
      action: "sign_in_on_computer",
      canContinue: false,
      program: "Codex",
      reason: "signed_out",
      text: "On your computer, open Life’s menu and choose AI accounts. Sign in to Codex, then ask again.",
    },
    {
      action: "open_agents_settings",
      canContinue: false,
      reason: "no_agent_choice",
      text: "Choose an AI account for Ask Life.",
    },
    {
      action: "open_agents_settings",
      canContinue: false,
      reason: "memory_only",
      text: "DeepSeek covers memory only. Choose an account for Ask Life.",
    },
    {
      action: "open_agents_settings",
      canContinue: false,
      reason: "account_mismatch",
      text: "Ask Life is set to a different account than this session. Choose one in Settings › AI usage.",
    },
    {
      action: "open_agents_settings",
      canContinue: false,
      model: "old-model",
      program: "Claude",
      reason: "model_unavailable",
      text: "Claude no longer offers old-model. Pick another model.",
    },
    {
      action: "open_ai_accounts",
      canContinue: false,
      program: "Codex",
      reason: "account_unavailable",
      text: "Codex isn't available on your computer now.",
    },
    {
      action: undefined,
      canContinue: true,
      reason: "check_unavailable",
      text: "Life couldn't check your AI account. Try again in a moment.",
    },
    {
      action: "open_ai_accounts",
      canContinue: false,
      program: "Claude",
      reason: "missing_host_hooks",
      text: "Life can't run safely on Claude right now.",
    },
    {
      action: "open_agents_settings",
      canContinue: false,
      reason: "isolated_unavailable",
      text: "This can't run in Isolated mode right now. Choose a supported OpenRouter model or switch to Full Access in Settings.",
    },
    {
      action: undefined,
      canContinue: true,
      reason: "previous_work_unconfirmed",
      text: "Life couldn't confirm that earlier work on this finished. Check the computer where it ran, or start a new request.",
    },
  ] as const;

  for (const c of cases) {
    const raw = encodeStoredFailure({
      failure: "pre_prompt_refusal",
      ...("model" in c ? { model: c.model } : {}),
      ...("program" in c ? { program: c.program } : {}),
      reason: c.reason,
    });
    expect(isInterrupted(raw)).toBe(c.canContinue);
    expect(presentThreadFailure(raw, ctx)).toEqual({
      ...(c.action !== undefined ? { action: c.action } : {}),
      canContinue: c.canContinue,
      isBlocked: false,
      text: c.text,
    });
  }
});

test("a denied request offers Continue and names no sign-out, and other denial words stay as they are", () => {
  const ctx = { timeZoneOf: () => "UTC" };
  const denied = PROVIDER_FAILURE.permission_error;
  expect(denied).not.toMatch(/sign/i);
  expect(isInterrupted(denied)).toBe(true);
  expect(isProviderFailure(denied)).toBe(true);
  expect(presentThreadFailure(denied, ctx)).toEqual({
    canContinue: true,
    isBlocked: false,
    text: denied,
  });
  // Only Life's own line is that failure: similar words are never read for meaning, rewritten or offered Continue.
  for (const other of [
    "denied access",
    "The AI provider denied access.",
    "403 Forbidden: sign in again to use this model",
    "The calendar refused permission to add this event.",
  ]) {
    expect(isInterrupted(other)).toBe(false);
    expect(isProviderFailure(other)).toBe(false);
    expect(presentThreadFailure(other, ctx)).toEqual({
      canContinue: false,
      isBlocked: false,
      text: other,
    });
  }
});
