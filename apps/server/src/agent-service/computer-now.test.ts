import { describe, expect, it, spyOn } from "bun:test";

import { z } from "zod";

import { insideDataTagOf } from "../core/data-tag";
import { recordGoogleConsentRevision } from "../core/gog";
import { buildServer } from "../host/http/mcp";
import { capabilitiesAtConnector } from "../host/http/mcp-tool";
import { LIFE_STATUS_TOOLS } from "../host/http/tools/life-status-tools";
import * as integrations from "../host/integrations/integrations";
import type { Integration } from "../host/integrations/integrations";
import type { AccessStatuses } from "../memory/asks/access";
import { readComputerNow } from "./computer-now";

// What a full turn is told of the computer as it starts. Made-up connections.

const Said = z.object({
  connectionsCheckedAt: z.string().optional(),
  connectionsNotWorking: z.union([
    z.string(),
    z.array(z.looseObject({ name: z.string() })),
  ]),
  featuresOff: z.array(z.object({ name: z.string(), setting: z.string() })),
  permissionsOff: z
    .union([
      z.string(),
      z.array(
        z.object({
          gives: z.string(),
          name: z.string(),
          allowAt: z.string().optional(),
          openStep: z.string().optional(),
          status: z.string(),
        })
      ),
    ])
    .optional(),
  screen: z.string(),
  unlock: z.string().optional(),
});
const unlocked = () => Promise.resolve(false);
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

const ALL_ON: AccessStatuses = {
  statuses: {
    accessibility: "done",
    automation: "done",
    calendars: "done",
    contacts: "missing",
    full_disk_access: "done",
    photos: "missing",
    reminders: "done",
    screen_recording: "done",
  },
};

const read = async (
  isLocked: () => Promise<boolean | null>,
  readIntegrations: (() => Promise<Integration[]>) | null = () =>
    Promise.resolve([]),
  unlocksFromPhone = true,
  more: Pick<
    NonNullable<Parameters<typeof readComputerNow>[0]>,
    "readAccess" | "readSettings"
  > & { asksFullDiskAccess?: boolean } = {}
) =>
  Said.parse(
    JSON.parse(
      insideDataTagOf(
        (await readComputerNow({
          isOwn: true,
          platform: {
            asksFullDiskAccess: more.asksFullDiskAccess ?? true,
            readIsLocked: isLocked,
            unlocksFromPhone,
          },
          readAccess: more.readAccess ?? (() => Promise.resolve(ALL_ON)),
          ...(readIntegrations && { readIntegrations }),
          readSettings: more.readSettings ?? (() => ({})),
        })) ?? "null"
      )
    )
  );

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
    const said = await read(never, never, true, { readAccess: never });
    expect(performance.now() - started).toBeLessThan(1900);
    expect(said).toMatchObject({
      connectionsNotWorking: "not checked yet",
      permissionsOff: "not checked",
      screen: "unknown",
    });
  });

  it("names only the connections that don't work, and nothing else of them", async () => {
    const said = await read(unlocked, () =>
      Promise.resolve([
        row("Works", "working"),
        row("Off", "off"),
        {
          ...row("Chat", "broken", "Signed out."),
          fixAt: "life://open?screen=settings/phone/messaging-networks",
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

  it("an AI setup link is never repeated from the cache after sign-in", async () => {
    const signedOut = {
      ...row("Memory", "waiting_on_user"),
      id: "ai",
      openStep: "ai",
    };
    const blocked = await read(unlocked, () => Promise.resolve([signedOut]));
    expect(blocked.connectionsNotWorking).toMatchObject([
      { name: "Memory", openStep: "ai" },
    ]);
    const fixed = await read(unlocked, () =>
      Promise.resolve([row("Memory", "working")])
    );
    expect(fixed.connectionsNotWorking).toEqual([]);
  });

  it("the turn and read_integrations recheck speech even while the apps have a cached setup result", async () => {
    const tool = LIFE_STATUS_TOOLS.find((t) => t.name === "read_integrations");
    if (!tool) throw new Error("Missing read_integrations");
    const speech: Integration = {
      ...row("Speech", "waiting_on_user"),
      group: "voice",
      id: "voice",
      openStep: "transcription",
    };
    const server = buildServer();
    const call = (app?: "phone" | "mac") =>
      tool.run(
        {},
        {
          can: capabilitiesAtConnector(server),
          isHisPhone: app === "phone",
          isMacApp: app === "mac",
          reader: app ? { kind: "owner" } : { kind: "agent", id: "worker" },
          report: () => undefined,
          server,
        }
      );
    const turn = async () => (await read(unlocked, null)).connectionsNotWorking;
    const cache = spyOn(integrations, "integrationsNow").mockResolvedValue([
      speech,
    ]);
    const live = spyOn(integrations, "readAgentIntegrations").mockResolvedValue(
      [speech]
    );
    try {
      expect(await turn()).toMatchObject([
        { name: "Speech", openStep: "transcription" },
      ]);
      expect(live).toHaveBeenLastCalledWith();
      expect(await call()).toEqual([speech]);
      expect(live).toHaveBeenLastCalledWith("tool");
      const repaired: Integration = {
        ...row("Speech", "working"),
        group: "voice",
        id: "voice",
      };
      live.mockResolvedValue([repaired]);
      expect(await call("phone")).toEqual([speech]);
      expect(await call("mac")).toEqual([speech]);
      expect(live).toHaveBeenCalledTimes(2);
      expect(await call()).toEqual([repaired]);
      expect(await turn()).toEqual([]);
    } finally {
      live.mockRestore();
      cache.mockRestore();
    }
  });

  it("a late sign-out read never becomes a later turn's advice after the owner has repaired it", async () => {
    const old = Promise.withResolvers<Integration[]>();
    const pending = read(unlocked, () => old.promise);
    const fresh = () => Promise.resolve([row("AI", "working")]);
    expect((await read(unlocked, fresh)).connectionsNotWorking).toEqual([]);
    old.resolve([{ ...row("AI", "waiting_on_user"), openStep: "ai" }]);
    await pending;
    expect((await read(unlocked, fresh)).connectionsNotWorking).toEqual([]);
  });

  it("a Google consent change drops even a settled connection summary", async () => {
    await read(unlocked, () => Promise.resolve([row("Old", "broken")]));
    recordGoogleConsentRevision();
    const refreshed = await read(unlocked, () => Promise.resolve([]));
    expect(refreshed.connectionsNotWorking).toEqual([]);
  });

  it("says none when all work, and not checked when the read failed", async () => {
    expect(
      (await read(unlocked, () => Promise.resolve([row("Works", "working")])))
        .connectionsNotWorking
    ).toStrictEqual([]);
    expect(
      (await read(unlocked, () => Promise.reject(new Error("down"))))
        .connectionsNotWorking
    ).toBe("not checked yet");
  });

  it("reports an inconclusive check without suggesting setup or listing every idle connection", async () => {
    const said = await read(unlocked, () =>
      Promise.resolve([
        { ...row("Google", "connecting", "Could not check."), isUnread: true },
        row("New", "connecting"),
      ])
    );
    expect(said.connectionsNotWorking).toEqual([
      { name: "Google", state: "connecting", why: "Could not check." },
    ]);
  });

  it("names each permission that is off with the step that opens it, never those setup doesn't ask for", async () => {
    expect((await read(unlocked)).permissionsOff).toStrictEqual([]);
    const { reminders: _, ...withoutReminders } = ALL_ON.statuses;
    const said = await read(unlocked, undefined, true, {
      readAccess: () =>
        Promise.resolve({
          statuses: { ...withoutReminders, screen_recording: "refused" },
        }),
    });
    expect(said.permissionsOff).toMatchObject([
      { status: "unknown" },
      { openStep: "permission:screen_recording", status: "refused" },
    ]);
    expect(said.permissionsOff?.[0]).not.toHaveProperty("openStep");
    const managed = await read(unlocked, undefined, true, {
      readAccess: () =>
        Promise.resolve({
          statuses: { ...ALL_ON.statuses, accessibility: "restricted" },
        }),
    });
    expect(managed.permissionsOff?.[0]).not.toHaveProperty("openStep");
  });

  it("names Messages automation without a step, and never calls it off while Messages may only be closed", async () => {
    const automationAs = async (automation: "missing" | "refused") =>
      (
        await read(unlocked, undefined, true, {
          readAccess: () =>
            Promise.resolve({ statuses: { ...ALL_ON.statuses, automation } }),
        })
      ).permissionsOff;
    const entry = {
      allowAt: "System Settings, Privacy & Security, Automation",
      gives: "React, reply, edit and unsend in Messages",
      name: "Automation of Messages",
    };
    expect(await automationAs("refused")).toStrictEqual([
      { ...entry, status: "refused" },
    ]);
    expect(await automationAs("missing")).toStrictEqual([
      { ...entry, status: "unknown" },
    ]);
  });

  it("calls a failed permissions read not checked, and has none to name on Windows", async () => {
    const readAccess = () => Promise.reject(new Error("no helper"));
    expect(
      (await read(unlocked, undefined, true, { readAccess })).permissionsOff
    ).toBe("not checked");
    expect(
      await read(unlocked, undefined, false, {
        asksFullDiskAccess: false,
        readAccess,
      })
    ).not.toHaveProperty("permissionsOff");
  });

  it("names the computer's features while they are off, Unlock only where the computer has it", async () => {
    const off = async (canUnlock: boolean, more: Parameters<typeof read>[3]) =>
      (await read(unlocked, undefined, canUnlock, more)).featuresOff.map(
        ({ setting }) => setting
      );
    expect(await off(true, {})).toStrictEqual([
      "host.screenOnPhone",
      "screen.remembersWords",
      "host.unlockFromPhone",
    ]);
    expect(
      await off(false, {
        readSettings: () => ({ host: { screenOnPhone: true } }),
      })
    ).toStrictEqual(["screen.remembersWords"]);
  });

  it("says nothing on a second Life: that computer isn't its owner's", async () => {
    expect(await readComputerNow({ isOwn: false })).toBeUndefined();
  });
});
