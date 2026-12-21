import { expect, spyOn, test } from "bun:test";

import { DAY, HOUR, MIN } from "../../core/clock";
import { isModelProviderReachable } from "../../models/llm";
import {
  integrationHealthOf,
  toneOf,
  waking,
  WHATSAPP_COPY_FAILED_WHY,
  WHATSAPP_STORE_ABSENT_WHY,
  wokeAt,
} from "./integration-health";

const now = Date.parse("2026-10-21T15:00:00.000Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

test("a source is red only when Life can't read it; silence is quiet, then amber past its limit", () => {
  expect(toneOf(ago(10 * MIN), DAY, now)).toEqual({
    tone: "ok",
    word: "receiving",
  });
  expect(toneOf(ago(5 * HOUR), DAY, now)).toEqual({
    tone: "idle",
    word: "quiet",
  });
  expect(toneOf(ago(25 * HOUR), DAY, now)).toEqual({
    tone: "warn",
    word: "silent",
  });
  expect(toneOf(null, DAY, now)).toEqual({ tone: "idle", word: "nothing yet" });
});

test("the Pendant is expected to hear him between 08:00 and 01:00 only, on the clock of the zone given", () => {
  // Lagos is UTC+1 all year: 06:30Z is 07:30 there.
  const at = (h: number) => new Date(Date.UTC(2026, 9, 21, h - 1, 30));
  expect(
    [7, 8, 13, 23, 24, 25, 28].map((h) => waking(at(h), "Africa/Lagos"))
  ).toEqual([false, true, true, true, true, false, false]);
  // The same instant in another zone: 07:30 in Lagos is 13:30 in Jakarta.
  expect(waking(at(7), "Asia/Jakarta")).toBe(true);
});

test("his waking hours began at 08:00, the day before after midnight: a night is not silence", () => {
  const lagos = (day: number, h: number) =>
    new Date(Date.UTC(2026, 9, day, h - 1, 30));
  const eight = new Date("2026-10-21T07:00:00.000Z");
  expect(wokeAt(lagos(21, 9), "Africa/Lagos")).toEqual(eight);
  expect(wokeAt(lagos(22, 0), "Africa/Lagos")).toEqual(eight);
  expect(wokeAt(lagos(22, 4), "Africa/Lagos")).toBeNull();
});

test("an integration turned off is off", () => {
  expect(
    integrationHealthOf({
      answering: true,
      kind: "voice",
      line: "",
      on: false,
      requirements: [],
    })
  ).toEqual({ state: "off", tone: "idle", word: "off" });
});

test("an unmet requirement wins over a failing read", () => {
  expect(
    integrationHealthOf({
      kind: "source",
      now,
      on: true,
      read: { error: "no such table", ok: false },
      requirements: [
        { check: "full_disk_access", done: false, kind: "permission" },
      ],
      silentAfter: DAY,
    })
  ).toEqual({
    state: "waiting_on_user",
    tone: "bad",
    why: "Turn on Full Disk Access for Life in System Settings.",
    word: "can't read",
  });
});

test("an import that is not there yet waits, quiet", () => {
  expect(
    integrationHealthOf({
      imported: true,
      kind: "source",
      missing: "not imported",
      now,
      on: true,
      read: { at: null, ok: true },
      requirements: [],
      silentAfter: DAY,
    })
  ).toEqual({
    state: "waiting_on_user",
    tone: "idle",
    why: "not imported",
    word: "not imported",
  });
});

test("a store that fails is broken, whatever it last read", () => {
  expect(
    integrationHealthOf({
      kind: "source",
      now,
      on: true,
      read: { at: ago(MIN), ok: true },
      requirements: [],
      silentAfter: DAY,
      storeFailing: "database is locked",
    })
  ).toEqual({
    state: "broken",
    tone: "bad",
    why: "database is locked",
    word: "unreadable",
  });
});

test("a bridge that is down is broken", () => {
  expect(
    integrationHealthOf({
      bridgeDown: "the bridge is not answering",
      kind: "source",
      now,
      on: true,
      read: { at: ago(MIN), ok: true },
      requirements: [],
      silentAfter: DAY,
    })
  ).toEqual({
    state: "broken",
    tone: "bad",
    why: "the bridge is not answering",
    word: "bridge down",
  });
});

test("a source that has read nothing yet is connecting", () => {
  expect(
    integrationHealthOf({
      kind: "source",
      now,
      on: true,
      read: { at: null, ok: true },
      requirements: [],
      silentAfter: DAY,
    })
  ).toEqual({ state: "connecting", tone: "idle", word: "nothing yet" });
});

test("a source that just heard something is working", () => {
  expect(
    integrationHealthOf({
      kind: "source",
      now,
      on: true,
      read: { at: ago(10 * MIN), ok: true },
      requirements: [],
      silentAfter: DAY,
    })
  ).toEqual({ state: "working", tone: "ok", word: "receiving" });
});

test("the pendant with a phone that stopped reporting is broken", () => {
  expect(
    integrationHealthOf({
      heardAt: ago(MIN),
      kind: "pendant",
      now,
      on: true,
      phoneSilent: true,
      readable: true,
      recording: true,
      requirements: [],
      silentAfter: DAY,
    })
  ).toEqual({
    state: "broken",
    tone: "bad",
    why: "Your phone hasn't reported to this computer for 12 hours.",
    word: "phone not reporting",
  });
});

test("the voice engine not answering carries its line", () => {
  expect(
    integrationHealthOf({
      answering: false,
      kind: "voice",
      line: "The voice server is not running.",
      on: true,
      requirements: [],
    })
  ).toEqual({
    state: "broken",
    tone: "bad",
    why: "The voice server is not running.",
    word: "not answering",
  });
});

test("a 503 proves reachability only and an offline AI names the unreachable host", async () => {
  const probe = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("busy", { status: 503 })
  );
  try {
    const online = await isModelProviderReachable("codex");
    expect(
      integrationHealthOf({
        host: "chatgpt.com",
        kind: "ai",
        on: true,
        online,
        requirements: [],
      }).word
    ).toBe("reachable");
  } finally {
    probe.mockRestore();
  }
  expect(
    integrationHealthOf({
      host: "api.anthropic.com",
      kind: "ai",
      on: true,
      online: false,
      requirements: [],
    })
  ).toEqual({
    state: "broken",
    tone: "bad",
    why: "Can't reach api.anthropic.com: no internet, or it is down.",
    word: "offline",
  });
});

test("Google reads his accounts once he's signed in: before that it waits on him, and off it's off", () => {
  const google = (on: boolean, done: boolean) =>
    integrationHealthOf({
      kind: "google",
      on,
      requirements: [{ done, kind: "sign_in", with: "google" }],
    });
  expect(google(true, true)).toEqual({
    state: "working",
    tone: "ok",
    word: "connected",
  });
  expect(google(true, false)).toEqual({
    state: "waiting_on_user",
    tone: "bad",
    why: "Sign in with Google.",
    word: "can't read",
  });
  expect(google(false, false)).toEqual({
    state: "off",
    tone: "idle",
    word: "off",
  });
});

test("payments go red once no bank sync worked for 12 hours, as when the watcher stopped unnoticed", () => {
  const payments = (
    sync:
      | { ok: true; okAt: string | null; error: string | null }
      | { ok: false; error: string }
  ) =>
    integrationHealthOf({
      kind: "payments",
      now,
      on: true,
      requirements: [],
      sync,
    });
  expect(payments({ error: null, ok: true, okAt: ago(6 * HOUR) })).toEqual({
    state: "working",
    tone: "ok",
    word: "fresh",
  });
  expect(payments({ error: null, ok: true, okAt: ago(16 * HOUR) })).toEqual({
    state: "broken",
    tone: "bad",
    why: "Last bank sync 16 hours ago; nothing has synced since.",
    word: "stale",
  });
  expect(
    payments({ error: "consent expired", ok: true, okAt: ago(13 * HOUR) }).why
  ).toBe("Last bank sync 13 hours ago; the bank read fails: consent expired");
  expect(payments({ error: null, ok: true, okAt: null }).state).toBe(
    "connecting"
  );
  expect(payments({ error: "money: not found", ok: false })).toEqual({
    state: "broken",
    tone: "bad",
    why: "money: not found",
    word: "can't read",
  });
});

test("an absent local store (`storeAbsent: true`) is reported as not found before blaming Full Disk Access", () => {
  const result = integrationHealthOf({
    kind: "source",
    missing: "Life couldn’t find Photos Library.photoslibrary in Pictures.",
    now,
    on: true,
    read: { error: "ENOENT", ok: false },
    requirements: [
      { check: "full_disk_access", done: false, kind: "permission" },
    ],
    silentAfter: 7 * 24 * HOUR,
    source: "photos",
    storeAbsent: true,
  });
  expect(result).toEqual({
    state: "waiting_on_user",
    tone: "idle",
    why: "Life couldn’t find Photos Library.photoslibrary in Pictures.",
    word: "not found",
  });
});

test("WhatsApp Desktop storeAbsent is broken with Desktop recovery after disabled and FDA checks, ahead of Photos and awaitingArchive", () => {
  const fda = (done: boolean) => [
    { check: "full_disk_access" as const, done, kind: "permission" as const },
  ];
  // Disabled: off, no notice.
  expect(
    integrationHealthOf({
      kind: "source",
      now,
      on: false,
      read: { at: ago(MIN), ok: true },
      requirements: fda(true),
      silentAfter: DAY,
      isWhatsappDesktop: true,
      storeAbsent: true,
    })
  ).toEqual({ state: "off", tone: "idle", word: "off" });

  // Missing Full Disk Access wins over storeAbsent for WhatsApp.
  expect(
    integrationHealthOf({
      awaitingArchive: true,
      kind: "source",
      missing: "Waiting for the first copy of WhatsApp chats from this Mac.",
      now,
      on: true,
      read: { error: "ENOENT", ok: false },
      requirements: fda(false),
      silentAfter: DAY,
      isWhatsappDesktop: true,
      storeAbsent: true,
    })
  ).toEqual({
    state: "waiting_on_user",
    tone: "bad",
    why: "Turn on Full Disk Access for Life in System Settings.",
    word: "can't read",
  });

  // Absent Desktop file with no archive yet (missing + awaitingArchive): broken with fixed Desktop recovery, not Photos waiting_on_user or connecting.
  expect(
    integrationHealthOf({
      awaitingArchive: true,
      kind: "source",
      missing: "Waiting for the first copy of WhatsApp chats from this Mac.",
      now,
      on: true,
      read: { error: "ENOENT", ok: false },
      requirements: fda(true),
      silentAfter: DAY,
      isWhatsappDesktop: true,
      storeAbsent: true,
    })
  ).toEqual({
    state: "broken",
    tone: "bad",
    why: WHATSAPP_STORE_ABSENT_WHY,
    word: "not found",
  });

  // Absent Desktop file with existing archived history: still broken with fixed Desktop recovery.
  expect(
    integrationHealthOf({
      kind: "source",
      now,
      on: true,
      read: { at: ago(MIN), ok: true },
      requirements: fda(true),
      silentAfter: DAY,
      isWhatsappDesktop: true,
      storeAbsent: true,
    })
  ).toEqual({
    state: "broken",
    tone: "bad",
    why: WHATSAPP_STORE_ABSENT_WHY,
    word: "not found",
  });
});

test("WhatsApp first copy is connecting, copy failure hides raw errors with retry guidance, and resume reflects current state", () => {
  const base = {
    kind: "source" as const,
    now,
    on: true,
    read: { at: ago(365 * DAY), ok: true as const },
    requirements: [
      {
        check: "full_disk_access" as const,
        done: true,
        kind: "permission" as const,
      },
    ],
    silentAfter: DAY,
    isWhatsappDesktop: true,
    storeAbsent: false,
  };
  // Active first copy stays connecting even when oldest copied rows predate silentAfter.
  expect(integrationHealthOf({ ...base, firstCopyInProgress: true })).toEqual({
    state: "connecting",
    tone: "idle",
    word: "copying history",
  });

  // Failed copy during first copy or after: broken with retry guidance, no raw SQLite/path error.
  for (const extra of [
    {
      awaitingArchive: true,
      missing: "Waiting for the first copy of WhatsApp chats from this Mac.",
    },
    { firstCopyInProgress: true },
    { firstCopyInProgress: false },
  ]) {
    const failed = integrationHealthOf({
      ...base,
      ...extra,
      storeFailing:
        "SQLITE_BUSY: database is locked at /tmp/secret/ChatStorage.sqlite",
    });
    expect(failed).toEqual({
      state: "broken",
      tone: "bad",
      why: WHATSAPP_COPY_FAILED_WHY,
      word: "unreadable",
    });
    expect(failed.why).not.toContain("SQLITE_BUSY");
    expect(failed.why).not.toContain("ChatStorage.sqlite");
  }

  // Resume: back to connecting while first copy continues, then working once done.
  expect(
    integrationHealthOf({
      ...base,
      firstCopyInProgress: true,
      storeFailing: undefined,
    })
  ).toMatchObject({ state: "connecting" });
  expect(
    integrationHealthOf({
      ...base,
      firstCopyInProgress: false,
      read: { at: ago(MIN), ok: true },
    })
  ).toEqual({ state: "working", tone: "ok", word: "receiving" });
});
