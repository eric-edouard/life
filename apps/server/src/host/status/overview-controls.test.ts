import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import * as choices from "../../agent-service-reads/agent-choices";
import { clock, DAY } from "../../core/clock";
import { rowsOf } from "../../core/jsonl";
import { WINDOWS } from "../../core/platform";
import { SECRETS, writeSecret } from "../../core/secret";
import type { Settings } from "../../core/settings";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { PROVIDERS } from "../../models/llm";
import { OwnerChange } from "../../records/owner-change";
import { NETWORKS } from "../../sources/shared/networks";
import { OverviewControl } from "../../wire/overview";
import { changeBridgeSource } from "../bridges/bridges";
import * as pairing from "../connector/oauth-store";
import { OWNER_CHANGES } from "../health/owner-changes";
import { hostPlatform } from "../platform/host-platform";
import type { PowerNow } from "../platform/host-platform-contract";
import * as gate from "../settings/settings-gate";
import type { ControlsRead } from "./overview-controls";
import {
  aiControlsOf,
  appControlsOf,
  backupControlsOf,
  chooseOnOverview,
  computerControlsOf,
  drawn,
  readReadyEngines,
  sourceControlOf,
} from "./overview-controls";

const BEFORE: Settings = readSettings();
const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  writeSettings(SETTINGS, BEFORE);
});

const awake: PowerNow = {
  battery: 80,
  idleSeconds: 1,
  isGranted: true,
  isHeld: true,
  isHot: false,
  isOnBattery: false,
};
const mac: ControlsRead["host"] = {
  callListener: () => "/life-listen",
  computerWord: "Mac",
};
const read = (own: Partial<ControlsRead> = {}): ControlsRead => ({
  host: mac,
  isScreenAllowed: true,
  power: awake,
  settings: readSettings(),
  ...own,
});
const settingsWith = (parts: Parameters<typeof setSettings>[0]) => {
  setSettings(parts);
  return readSettings();
};
const changesNow = () => rowsOf(OWNER_CHANGES, OwnerChange).length;
const catalog = choices.AgentChoices.parse({
  at: "2026-12-23T09:00:00.000Z",
  instances: ["claudeAgent", "codex"].map((instanceId) => ({
    driver: instanceId,
    instanceId,
    label: instanceId === "codex" ? "ChatGPT" : "Claude",
    models: [],
  })),
});
const listing = (value: typeof catalog | undefined) =>
  spies.push(spyOn(choices, "readAgentChoices").mockReturnValue(value));

test("every control the panels draw has the wire's shape, and a switch is on or off", () => {
  const all = [
    ...computerControlsOf(read()),
    ...aiControlsOf(read({ catalog, engines: ["claude", "openrouter"] })),
    ...backupControlsOf(
      read({
        settings: settingsWith({ backup: { repository: "/Volumes/Made up" } }),
      })
    ),
    sourceControlOf(read(), { id: "mail", name: "Mail" }),
    ...appControlsOf({
      apps: [{ client: "c1", name: "Claude", usedAt: new Date() }],
    }),
  ];
  const controls = OverviewControl.array().parse(drawn(all, "PC"));
  expect(JSON.stringify(controls)).not.toContain("this Mac");
  for (const { choices: offered, look, now } of controls) {
    const ids = offered.map((c) => c.id);
    expect(now === null || ids.includes(now)).toBe(true);
    expect(look === "switch" ? ids : ["on", "off"]).toEqual(["on", "off"]);
  }
});

test("overview-source-choices: hidden, off and shown again each save both lists at once, and off keeps the hidden mark", async () => {
  setSettings({ memory: null, sources: ["gmail", "notes"] });
  await expect(
    chooseOnOverview("source:gmail", "hidden", false)
  ).rejects.toThrow("Are you sure");
  expect(readSettings().memory?.hiddenSources).toBeUndefined();
  await chooseOnOverview("source:gmail", "hidden", true);
  expect(readSettings().memory?.hiddenSources).toEqual(["gmail"]);
  await chooseOnOverview("source:gmail", "off", false);
  expect(readSettings()).toMatchObject({
    memory: { hiddenSources: ["gmail"] },
    sources: ["notes"],
  });
  await chooseOnOverview("source:gmail", "shown", true);
  expect(readSettings().sources).toEqual(["notes", "gmail"]);
  expect(readSettings().memory?.hiddenSources ?? []).toEqual([]);
});

test("overview-source-choice-keeps-a-new-link: a network linked while another source is switched off stays on", async () => {
  setSettings({ sources: ["gmail", "notes"] });
  const network = NETWORKS.find((n) => n.name === "whatsapp");
  if (!network) {
    throw new Error("no made-up network");
  }
  // Between the gate's checks and its write, a bridge finishes linking.
  let linked = false;
  const write = gate.changeSetting;
  spies.push(
    spyOn(gate, "changeSetting").mockImplementation(
      async (changes, ...rest) =>
        await write(
          changes.map((c, i) => ({
            ...c,
            value: (now: unknown) => {
              const made = gate.isValueFrom(c.value) ? c.value(now) : c.value;
              if (i === 0 && !linked) {
                linked = true;
                changeBridgeSource(network, true);
              }
              return made;
            },
          })),
          ...rest
        )
    )
  );
  await chooseOnOverview("source:gmail", "off", false);
  expect(readSettings().sources).toEqual(["notes", "whatsapp"]);
});

test("photos-source-from-window-sets-describe-photos: turning Photos on here starts its describing too", async () => {
  setSettings({ describePhotos: null, sources: ["gmail"] });
  const outcome = await chooseOnOverview("source:photos", "shown", true).then(
    () => readSettings().describePhotos?.from ?? "",
    (error: unknown) => (error instanceof Error ? error.message : String(error))
  );
  expect(outcome).toMatch(
    WINDOWS ? /This can’t be changed on this computer\./u : /^\d{4}-\d\d-\d\d$/u
  );
});

test("overview-choice-same-writes-nothing: what is already so logs no change", async () => {
  setSettings({ openAtLogin: true });
  const was = changesNow();
  await chooseOnOverview("login", "on", false);
  expect(changesNow()).toBe(was);
  await chooseOnOverview("login", "off", false);
  expect([readSettings().openAtLogin, changesNow()]).toEqual([false, was + 1]);
});

test("a control or choice that isn't offered is refused and saves nothing", async () => {
  const was = readSettings();
  for (const [control, choice] of [
    ["engine", "claude"],
    ["source:git-of-nobody", "off"],
    ["source:gmail", "sideways"],
    ["limit", "7"],
    ["app:nobody", "disconnect"],
  ] as const) {
    await expect(chooseOnOverview(control, choice, true)).rejects.toThrow(
      "Not done"
    );
  }
  expect(readSettings()).toEqual(was);
});

test("overview-screen-alone: calls and the screen each turn on by themselves, whatever the phone's view is", async () => {
  spies.push(
    spyOn(hostPlatform, "callListener").mockReturnValue("/life-listen")
  );
  const asked = spyOn(hostPlatform.screenAccess, "ask").mockResolvedValue();
  const access = spyOn(hostPlatform.screenAccess, "read").mockResolvedValue({
    accessibility: "missing",
    microphone: "missing",
    screen_recording: "missing",
  });
  spies.push(asked, access);
  for (const screenOnPhone of [true, false]) {
    setSettings({ host: { screenOnPhone }, screen: null, voice: null });
    await chooseOnOverview("calls", "on", true);
    expect(readSettings()).toMatchObject({
      host: { screenOnPhone },
      voice: { listensToCalls: true },
    });
    expect(readSettings().screen?.remembersWords).toBeUndefined();
  }
  // Life's listener asks macOS for calls itself.
  expect(asked).not.toHaveBeenCalled();
  expect(await chooseOnOverview("screen-words", "on", true)).toEqual({
    done: true,
  });
  expect(readSettings().screen?.remembersWords).toBe(true);
  expect(asked.mock.calls).toEqual([["screen_recording"]]);
  expect(readSettings().host?.screenOnPhone).toBe(false);
});

test("overview-sleep: with agents off only never sleep is written; with agents on both are; Never without the password opens setup", async () => {
  spies.push(spyOn(hostPlatform.power, "read").mockResolvedValue(awake));
  setSettings({ agentService: null, host: { neverSleep: true } });
  const sleep = () => computerControlsOf(read({ settings: readSettings() }))[0];
  expect(sleep()?.choices.map((c) => c.id)).toEqual(["never", "system"]);
  await chooseOnOverview("sleep", "system", true);
  expect(readSettings()).toMatchObject({ host: { neverSleep: false } });
  expect(readSettings().agentService).toBeUndefined();
  setSettings({ agentService: {} });
  expect(sleep()?.now).toBe("idle");
  await chooseOnOverview("sleep", "system", false);
  expect(readSettings().agentService?.keepAwake).toBe(false);
  await chooseOnOverview("sleep", "never", false);
  expect(sleep()?.now).toBe("never");
  const [stuck] = drawn(
    computerControlsOf(read({ power: { ...awake, isGranted: false } })),
    "Mac"
  );
  expect(stuck?.choices[0]?.does).toEqual({ kind: "page", page: "power" });
  expect(stuck?.fix?.words).toBe("Finish");
});

test("overview-agent-ai: no catalog, no choice; the account in use keeps its model; another is saved alone", async () => {
  const picked = { instanceId: "claudeAgent", model: "made-up-large" };
  setSettings({ agentService: { defaultSelection: picked } });
  listing(undefined);
  expect(aiControlsOf(read()).map((c) => c.id)).toEqual(["limit"]);
  await expect(chooseOnOverview("agent-ai", "codex", true)).rejects.toThrow(
    "Not done"
  );
  listing(catalog);
  await chooseOnOverview("agent-ai", "claudeAgent", true);
  expect(readSettings().agentService?.defaultSelection).toEqual(picked);
  await expect(chooseOnOverview("agent-ai", "gone", true)).rejects.toThrow(
    "Not done"
  );
  await chooseOnOverview("agent-ai", "codex", true);
  expect(readSettings().agentService?.defaultSelection).toEqual({
    instanceId: "codex",
  });
});

/** Made-up pairings: a phone, an agent, two apps under one name and one whose tokens all ran out. */
const pairings = () => {
  const now = clock().getTime();
  const left = (days: number) => now + days * DAY;
  const client = (name: string) => ({ name, redirects: [] });
  return JSON.stringify({
    clients: {
      "agent-1": client("Claude"),
      "app-1": client("Claude"),
      "app-2": client("Claude"),
      "app-3": client("Notes Helper"),
      "idle-agent": client("Claude"),
      "phone-1": { ...client("Claude"), phone: true },
    },
    refresh: {
      a: { client: "app-1", expires: left(90) },
      b: { client: "app-2", expires: left(50) },
      // Used a moment ago: its minute left says nothing of when it was made.
      c: { client: "app-2", expires: now + 30_000, uses: 1 },
      d: { client: "app-3", expires: left(80) },
      e: { agent: "worker", client: "agent-1", expires: left(90) },
      f: { agent: "worker", client: "idle-agent", expires: left(-1) },
      g: { client: "phone-1", expires: left(90) },
    },
  });
};

test("overview-disconnect: one row a name ends every connection under it after a yes; a proven phone and an agent are not reached", async () => {
  const kept = existsSync(SECRETS.oauth)
    ? readFileSync(SECRETS.oauth, "utf8")
    : undefined;
  try {
    writeSecret("oauth", pairings());
    const shown = appControlsOf({ apps: pairing.readConnectedApps() });
    const [twins, alone] = shown;
    expect(shown).toHaveLength(2);
    expect(twins?.detail).toMatch(
      /^2 connections\. Last used today at \d+:\d\d\.$/u
    );
    expect(twins?.choices[0]?.confirm?.words).toStartWith(
      "Claude can’t read your memory any more. This ends its 2 connections."
    );
    expect(alone?.detail).toMatch(/^Last used /u);
    for (const [id, sure] of [
      [twins?.id, false],
      ["app:nobody", true],
    ] as const) {
      await expect(
        chooseOnOverview(id ?? "", "disconnect", sure)
      ).rejects.toThrow("Not done");
    }
    expect(pairing.readConnectedApps()).toHaveLength(3);
    const before = pairing.readPairedApps().map((a) => a.client);
    await chooseOnOverview(twins?.id ?? "", "disconnect", true);
    expect(pairing.readConnectedApps().map((a) => a.client)).toEqual(["app-3"]);
    expect(pairing.readPairedApps().map((a) => a.client)).toEqual(
      before.filter((c) => c !== "app-1" && c !== "app-2")
    );
  } finally {
    if (kept === undefined) {
      rmSync(SECRETS.oauth, { force: true });
    } else {
      writeSecret("oauth", kept);
    }
  }
});

test("overview-unread-ai: a check that couldn’t ask keeps its AI, unless its program is missing", async () => {
  spies.push(
    spyOn(PROVIDERS.claude, "check").mockResolvedValue({
      installed: true,
      isUnread: true,
      signedIn: false,
    }),
    spyOn(PROVIDERS.codex, "check").mockResolvedValue({
      installed: false,
      isUnread: true,
      signedIn: false,
    })
  );
  const ready = await readReadyEngines();
  expect(ready).toContain("claude");
  expect(ready).not.toContain("codex");
});

test("overview-memory-ai: OpenRouter is offered by its key alone, never asked its balance; a switch asks first", async () => {
  const key = process.env.OPENROUTER_API_KEY;
  const balance = spyOn(PROVIDERS.openrouter, "check").mockRejectedValue(
    new Error("the balance was asked")
  );
  spies.push(balance);
  for (const engine of ["claude", "codex"] as const) {
    spies.push(
      spyOn(PROVIDERS[engine], "check").mockResolvedValue({
        installed: true,
        signedIn: engine === "claude",
      })
    );
  }
  try {
    process.env.OPENROUTER_API_KEY = "made-up";
    setSettings({ engine: "claude" });
    expect(await readReadyEngines()).toEqual(["openrouter", "claude"]);
    await expect(
      chooseOnOverview("memory-ai", "openrouter", false)
    ).rejects.toThrow("Are you sure");
    await expect(chooseOnOverview("memory-ai", "codex", true)).rejects.toThrow(
      "Not done"
    );
    expect(readSettings().engine).toBe("claude");
    await chooseOnOverview("memory-ai", "openrouter", true);
    expect(readSettings().engine).toBe("openrouter");
    expect(balance).not.toHaveBeenCalled();
  } finally {
    if (key === undefined) {
      delete process.env.OPENROUTER_API_KEY;
    } else {
      process.env.OPENROUTER_API_KEY = key;
    }
  }
});

test("overview-sleep-own-hold: another app is named only when the hold isn't Life's", () => {
  setSettings({ host: { neverSleep: false } });
  const said = (isHeldByLife?: boolean) =>
    computerControlsOf(
      read({
        power: {
          ...awake,
          ...(isHeldByLife !== undefined && { isHeldByLife }),
        },
      })
    )[0]?.detail;
  expect([said(true), said()]).toEqual([null, null]);
  expect(said(false)).toBe("Another app keeps it awake now.");
});

test("overview-windows-controls: calls and the screen's words are offered on both computers", () => {
  for (const computerWord of ["Mac", "PC"] as const) {
    const ids = computerControlsOf(
      read({ host: { ...mac, computerWord } })
    ).map((c) => c.id);
    expect(ids).toContain("screen-words");
    expect(ids).toContain("calls");
  }
});

test("overview-screen-words: its line says what it read today, or the one thing it needs", () => {
  const said = (own: Partial<ControlsRead>) => {
    const control = computerControlsOf(
      read({
        settings: { ...BEFORE, screen: { remembersWords: true } },
        ...own,
      })
    ).find((c) => c.id === "screen-words");
    return [control?.detail, control?.fix?.words];
  };
  expect(said({ screenWindows: 1240 })).toEqual([
    "1,240 windows today",
    undefined,
  ]);
  expect(said({ screenWindows: 0 })).toEqual(["Nothing yet today", undefined]);
  expect(said({ isScreenAllowed: false, screenWindows: 3 })).toEqual([
    "Needs Screen Recording",
    "Allow",
  ]);
  expect(said({ unreadLanguage: "French" })).toEqual([
    "Needs text reading for French",
    "Fix",
  ]);
  expect(said({ settings: { ...BEFORE, screen: undefined } })).toEqual([
    "Find anything you saw on it",
    undefined,
  ]);
});

test("overview-screen-apps: an app is left out and read again by his own entry, the others kept", async () => {
  setSettings({ screen: { excludedApps: ["Diary"], remembersWords: true } });
  await chooseOnOverview("screen-app:Mail", "excluded", false);
  expect(readSettings().screen?.excludedApps).toEqual(["Diary", "Mail"]);
  await chooseOnOverview("screen-app:Diary", "read", false);
  expect(readSettings().screen).toEqual({
    excludedApps: ["Mail"],
    remembersWords: true,
  });
  await expect(
    chooseOnOverview("screen-app: ", "excluded", false)
  ).rejects.toThrow("can’t be changed");
});
