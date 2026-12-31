import { describe, expect, test } from "bun:test";

import type { MoveReceipt } from "../backups/move-receipt";
import type { MoveChecks } from "./move-summary";
import { isAnswerFresh, moveSummaryOf } from "./move-summary";

const RECEIPT: MoveReceipt = {
  failed: [],
  had: { apps: [] },
  handoff: "read",
  restoredAt: "2026-12-28T10:00:00.000Z",
  used: { connectedLives: false, onePassword: false, phone: true, plugins: [] },
  version: 1,
  voice: true,
};
const NOTHING: MoveChecks = {
  address: undefined,
  apps: [],
  hasLiveVoiceKey: false,
  isAddressWaiting: false,
  onePassword: "refused",
  openRouter: "refused",
  plugins: [],
  used: {
    connectedLives: false,
    onePassword: false,
    phone: false,
    plugins: [],
  },
};
const google = {
  group: "sources",
  id: "google",
  name: "Google",
  state: "waiting_on_user",
} as const;
const whatsapp = {
  group: "messaging",
  id: "network:whatsapp",
  name: "WhatsApp",
  setup: "offered",
  // Its messages came with the backup, so its source reads as working.
  state: "working",
} as const;
const statesOf = (
  receipt: MoveReceipt,
  rows: Parameters<typeof moveSummaryOf>[1] = [],
  now: Partial<MoveChecks> = {}
) =>
  Object.fromEntries(
    moveSummaryOf(receipt, rows, { ...NOTHING, ...now }).lines.map((l) => [
      l.id,
      l.state,
    ])
  );

describe("what is left after a move", () => {
  test("only what was used is listed, and none ticks before it works", () => {
    const off = { ...whatsapp, id: "network:signal", state: "off" } as const;
    expect(statesOf(RECEIPT, [google, whatsapp, off])).toEqual({
      google: "todo",
      "network:whatsapp": "todo",
      phone: "todo",
    });
    expect(
      statesOf(
        RECEIPT,
        [
          { ...google, state: "working" },
          { ...whatsapp, setup: "connected" },
        ],
        { used: { ...NOTHING.used, phone: true } }
      )
    ).toEqual({ google: "done", "network:whatsapp": "done", phone: "done" });
  });

  test("a check that couldn't tell is said, never shown as done", () => {
    expect(
      statesOf(RECEIPT, [
        { ...google, state: "connecting" },
        { ...whatsapp, setup: "unknown" },
      ])
    ).toMatchObject({ google: "unknown", "network:whatsapp": "unknown" });
  });

  test("an older backup can't say what else was used", () => {
    expect(statesOf({ ...RECEIPT, handoff: "none", used: undefined })).toEqual({
      others: "unknown",
      phone: "todo",
    });
  });

  test("a part that didn't come over stays failed until it works here", () => {
    const failed: MoveReceipt = {
      ...RECEIPT,
      address: "ines.hostedbyme.app",
      failed: ["address", "apps", "liveVoice", "openrouter"],
    };
    expect(statesOf(failed)).toMatchObject({
      address: "failed",
      apps: "failed",
      liveVoice: "failed",
      openrouter: "failed",
    });
    // Another address chosen here works as well.
    expect(
      statesOf(failed, [], {
        address: "other.hostedbyme.app",
        apps: ["app"],
        hasLiveVoiceKey: true,
        openRouter: "works",
      })
    ).toEqual({
      address: "done",
      apps: "done",
      liveVoice: "done",
      openrouter: "done",
      phone: "todo",
    });
    expect(statesOf({ ...RECEIPT, handoff: "unreadable" })).toMatchObject({
      address: "failed",
      apps: "failed",
    });
  });

  test("an address on its way is unknown, refused is failed, arrived ticks", () => {
    const carried = { ...RECEIPT, address: "ines.hostedbyme.app" };
    expect(statesOf(carried, [], { isAddressWaiting: true }).address).toBe(
      "unknown"
    );
    expect(statesOf(carried).address).toBe("failed");
    expect(
      statesOf(carried, [], { address: "ines.hostedbyme.app" }).address
    ).toBe("done");
    // Refused, on a computer that kept its own address and app: those were never what was lost.
    const back: MoveReceipt = {
      ...carried,
      failed: ["apps"],
      had: { address: "own.hostedbyme.app", apps: ["own"] },
    };
    const own = { address: "own.hostedbyme.app", apps: ["own"] };
    expect(statesOf(back, [], own)).toMatchObject({
      address: "failed",
      apps: "failed",
    });
    expect(
      statesOf(back, [], {
        address: "new.hostedbyme.app",
        apps: ["own", "new"],
      })
    ).toMatchObject({ address: "done", apps: "done" });
    // Until it arrives, the one this computer already had doesn't stand for it.
    expect(
      statesOf(back, [], {
        address: "own.hostedbyme.app",
        isAddressWaiting: true,
      }).address
    ).toBe("unknown");
  });

  test("only what the old computer surely used holds the list open", () => {
    const heldBy = (
      receipt: Partial<MoveReceipt>,
      now: Partial<MoveChecks> = {}
    ) =>
      moveSummaryOf({ ...RECEIPT, ...receipt }, [], { ...NOTHING, ...now })
        .lines.filter(
          (line) => line.state !== "done" && line.isOptional !== true
        )
        .map((line) => line.id);
    expect(heldBy({ handoff: "none", used: undefined })).toEqual([]);
    expect(heldBy({ handoff: "unreadable", used: undefined })).toEqual([]);
    expect(heldBy({ failed: ["address", "apps"] })).toEqual([
      "address",
      "apps",
      "phone",
    ]);
    // An address of its own does; one still on its way is waited for.
    const kept = {
      address: "ines.hostedbyme.app",
      had: { address: "own.hostedbyme.app", apps: [] },
    };
    const own = { address: "own.hostedbyme.app" };
    expect(heldBy(kept, own)).toEqual(["phone"]);
    expect(heldBy(kept, { ...own, isAddressWaiting: true })).toEqual([
      "address",
      "phone",
    ]);
  });

  test("a saved sign-in ticks only once its service takes it", () => {
    const receipt: MoveReceipt = {
      ...RECEIPT,
      failed: ["openrouter"],
      used: { ...NOTHING.used, onePassword: true },
    };
    expect(
      statesOf(receipt, [], { onePassword: "refused", openRouter: "refused" })
    ).toEqual({ one_password: "todo", openrouter: "failed" });
    expect(
      statesOf(receipt, [], { onePassword: "unknown", openRouter: "unknown" })
    ).toEqual({ one_password: "unknown", openrouter: "unknown" });
    expect(
      statesOf(receipt, [], { onePassword: "works", openRouter: "works" })
    ).toEqual({ one_password: "done", openrouter: "done" });
  });

  test("plugins tick only with the keys they had, once they start; one that is off is not asked for", () => {
    const names = ["bank/BANK_TOKEN", "weather/WEATHER_KEY"];
    const receipt: MoveReceipt = {
      ...RECEIPT,
      used: { ...NOTHING.used, plugins: names },
    };
    const bank = {
      id: "bank",
      isOn: true,
      isStarted: true,
      keys: ["BANK_TOKEN"],
    };
    const weather = { ...bank, id: "weather", keys: ["WEATHER_KEY"] };
    const stateWith = (
      plugins: MoveChecks["plugins"],
      held: string[] = names
    ) =>
      statesOf(receipt, [], {
        plugins,
        used: { ...NOTHING.used, plugins: held },
      }).plugins;
    expect(stateWith([bank, weather])).toBe("done");
    expect(stateWith([bank, weather], [])).toBe("todo");
    // Another name than the plugin reads is no key.
    expect(
      stateWith([bank, weather], ["bank/BANK_TOKN", "weather/WEATHER_KEY"])
    ).toBe("todo");
    expect(stateWith([bank, { ...weather, isStarted: false }])).toBe("todo");
    // Its files didn't come.
    expect(stateWith([bank])).toBe("todo");
    const off = { isOn: false, isStarted: false };
    expect(stateWith([bank, { ...weather, ...off }], ["bank/BANK_TOKEN"])).toBe(
      "done"
    );
    expect(
      stateWith(
        [
          { ...bank, ...off },
          { ...weather, ...off },
        ],
        []
      )
    ).toBeUndefined();
    // A key it never reads was never used.
    expect(
      stateWith([{ ...bank, keys: [] }, weather], ["weather/WEATHER_KEY"])
    ).toBe("done");
  });

  test("1Password is asked again after an hour, or at once for a new sign-in", () => {
    const now = Date.parse("2026-12-28T12:00:00.000Z");
    const at = (minutes: number, state: "refused" | "works") =>
      isAnswerFresh(
        { askedAt: now - minutes * 60_000, savedAt: 1, state },
        1,
        now
      );
    expect(at(59, "works")).toBe(true);
    expect(at(60, "works")).toBe(false);
    expect(at(4, "refused")).toBe(true);
    expect(at(5, "refused")).toBe(false);
    expect(
      isAnswerFresh({ askedAt: now, savedAt: 1, state: "works" }, 2, now)
    ).toBe(false);
    expect(isAnswerFresh(undefined, 1, now)).toBe(false);
  });

  test("what is signed in from the phone has no button here", () => {
    const { lines } = moveSummaryOf(
      {
        ...RECEIPT,
        used: {
          connectedLives: true,
          onePassword: true,
          phone: false,
          plugins: ["weather/WEATHER_KEY", "bank/BANK_TOKEN"],
        },
        voice: false,
      },
      [],
      {
        ...NOTHING,
        used: { ...NOTHING.used, plugins: ["weather/WEATHER_KEY"] },
      }
    );
    expect(lines).toEqual([
      { id: "one_password", name: "1Password", state: "todo" },
      { id: "plugins", name: "Plugins", state: "todo" },
      { id: "connected_lives", name: "Connected Lives", state: "todo" },
    ]);
  });
});
