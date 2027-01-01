import { afterEach, describe, expect, it } from "bun:test";

import { z } from "zod";

import { forgetCached } from "../core/cached";
import { insideDataTagOf } from "../core/data-tag";
import type { Integration } from "../host/integrations/integrations";
import { readComputerNow } from "./computer-now";

// What a full turn is told of the computer as it starts. Made-up connections.

const KEY = "computer-now.connections";
afterEach(() => forgetCached(KEY));

const Said = z.object({
  connectionsCheckedAt: z.string().optional(),
  connectionsNotWorking: z.union([
    z.string(),
    z.array(z.looseObject({ name: z.string() })),
  ]),
  screen: z.string(),
  unlock: z.string().optional(),
});
const never = () => Promise.withResolvers<never>().promise;

const row = (
  name: string,
  state: Integration["state"],
  why?: string
): Integration => ({
  group: "messaging",
  holds: "12 messages since 2014",
  icon: "chat",
  id: `network:${name}`,
  name,
  privacy: "Made up",
  requirements: [],
  state,
  value: { answer: "a", ask: "b" },
  ...(why === undefined ? {} : { why }),
});

const read = async (
  isLocked: () => Promise<boolean | null>,
  readIntegrations: () => Promise<Integration[]> = () => Promise.resolve([]),
  unlocksFromPhone = true
) =>
  Said.parse(
    JSON.parse(
      insideDataTagOf(
        (await readComputerNow({
          isOwn: true,
          platform: { readIsLocked: isLocked, unlocksFromPhone },
          readIntegrations,
        })) ?? "null"
      )
    )
  );

/** The connections after their background read settled. */
const settled = async (readIntegrations: () => Promise<Integration[]>) => {
  const unlocked = () => Promise.resolve(false);
  expect((await read(unlocked, readIntegrations)).connectionsNotWorking).toBe(
    "not checked yet"
  );
  await Bun.sleep(20);
  return await read(unlocked, readIntegrations);
};

describe("computer_now", () => {
  it("names the screen and the way to unlock it; only a screen read unlocked is unlocked", async () => {
    const locked = await read(() => Promise.resolve(true));
    expect(locked).toMatchObject({
      screen: "locked",
      unlock: "ask_owner_to_unlock_host",
    });
    const open = await read(() => Promise.resolve(false));
    expect(open.screen).toBe("unlocked");
    expect(open).not.toHaveProperty("unlock");
    expect((await read(() => Promise.resolve(null))).screen).toBe("unknown");
    expect(
      (await read(() => Promise.reject(new Error("no ioreg")))).screen
    ).toBe("unknown");
    expect(
      (await read(() => Promise.resolve(true), undefined, false)).unlock
    ).toBe("only at the computer");
  });

  it("never holds a turn on a read that hangs", async () => {
    const started = performance.now();
    const said = await read(never, never);
    expect(performance.now() - started).toBeLessThan(2500);
    expect(said).toMatchObject({
      connectionsNotWorking: "not checked yet",
      screen: "unknown",
    });
  });

  it("names only the connections that don't work, and nothing else of them", async () => {
    const said = await settled(() =>
      Promise.resolve([
        row("Works", "working"),
        row("Off", "off"),
        {
          ...row("Chat", "broken", "Signed out."),
          canReconnectFromPhone: true,
        },
        row("Mail", "waiting_on_user", "Needs a sign-in."),
      ])
    );
    expect(said.connectionsNotWorking).toStrictEqual([
      {
        fixAt: "life://open?screen=settings/phone/messaging-networks",
        name: "Chat",
        state: "broken",
        why: "Signed out.",
      },
      { name: "Mail", state: "waiting_on_user", why: "Needs a sign-in." },
    ]);
    expect(Date.parse(said.connectionsCheckedAt ?? "")).not.toBeNaN();
  });

  it("says none when all work, and not checked when the read failed", async () => {
    expect(
      (await settled(() => Promise.resolve([row("Works", "working")])))
        .connectionsNotWorking
    ).toStrictEqual([]);
    forgetCached(KEY);
    expect(
      (await settled(() => Promise.reject(new Error("down"))))
        .connectionsNotWorking
    ).toBe("not checked yet");
  });

  it("says nothing on a second Life: that computer isn't its owner's", async () => {
    expect(await readComputerNow({ isOwn: false })).toBeUndefined();
  });
});
