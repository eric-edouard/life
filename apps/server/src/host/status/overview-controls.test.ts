import { afterEach, expect, spyOn, test } from "bun:test";

import * as choices from "../../agent-service-reads/agent-choices";
import { rowsOf } from "../../core/jsonl";
import type { Settings } from "../../core/settings";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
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
  readsScreenWords: true,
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
      apps: [{ client: "c1", isPhone: false, name: "Claude" }],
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
  setSettings({ memory: null, sources: ["mail", "notes"] });
  await expect(
    chooseOnOverview("source:mail", "hidden", false)
  ).rejects.toThrow("Are you sure");
  expect(readSettings().memory?.hiddenSources).toBeUndefined();
  await chooseOnOverview("source:mail", "hidden", true);
  expect(readSettings().memory?.hiddenSources).toEqual(["mail"]);
  await chooseOnOverview("source:mail", "off", false);
  expect(readSettings()).toMatchObject({
    memory: { hiddenSources: ["mail"] },
    sources: ["notes"],
  });
  await chooseOnOverview("source:mail", "shown", true);
  expect(readSettings().sources).toEqual(["notes", "mail"]);
  expect(readSettings().memory?.hiddenSources ?? []).toEqual([]);
});

test("overview-source-choice-keeps-a-new-link: a network linked while another source is switched off stays on", async () => {
  setSettings({ sources: ["mail", "notes"] });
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
  await chooseOnOverview("source:mail", "off", false);
  expect(readSettings().sources).toEqual(["notes", "whatsapp"]);
});

test("photos-source-from-window-sets-describe-photos: turning Photos on here starts its describing too", async () => {
  setSettings({ describePhotos: null, sources: ["mail"] });
  await chooseOnOverview("source:photos", "shown", true);
  expect(readSettings().describePhotos?.from).toMatch(/^\d{4}-\d\d-\d\d$/u);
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
    ["source:mail", "sideways"],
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
  // Windows doesn't read the screen's words: the choice isn't there.
  const refused = await chooseOnOverview("screen-words", "on", true).then(
    () => false,
    () => true
  );
  expect(refused).toBe(!hostPlatform.readsScreenWords);
  expect(asked.mock.calls).toEqual(
    hostPlatform.readsScreenWords ? [["screen_recording"]] : []
  );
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

test("overview-disconnect: an app goes after a yes; a phone and an agent are not offered", async () => {
  const revoked = spyOn(pairing, "revokePairedApp").mockReturnValue({
    client: "app-1",
    name: "Claude",
    revoked: true,
  });
  spies.push(
    revoked,
    spyOn(pairing, "readPairedApps").mockReturnValue([
      { client: "app-1", isPhone: false, name: "Claude" },
      { client: "phone-1", isPhone: true, name: "iPhone" },
      { agent: "worker", client: "agent-1", isPhone: false, name: "Claude" },
    ])
  );
  for (const [client, sure] of [
    ["app-1", false],
    ["phone-1", true],
    ["agent-1", true],
  ] as const) {
    await expect(
      chooseOnOverview(`app:${client}`, "disconnect", sure)
    ).rejects.toThrow("Not done");
  }
  expect(revoked).not.toHaveBeenCalled();
  await chooseOnOverview("app:app-1", "disconnect", true);
  expect(revoked.mock.calls[0]?.[0]).toBe("app-1");
});

test("overview-windows-controls: what Windows can't do is left out", () => {
  const ids = computerControlsOf(
    read({ host: { ...mac, computerWord: "PC", readsScreenWords: false } })
  ).map((c) => c.id);
  expect(ids).not.toContain("screen-words");
  expect(ids).toContain("calls");
});
