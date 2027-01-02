import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { DAY, realTime } from "../../core/clock";
import { writeJson } from "../../core/files";
import { isObject } from "../../core/json";
import {
  readLiveVoiceKeys,
  writeLiveVoiceKeys,
} from "../../core/live-voice-providers";
import type {
  LiveVoiceKeys,
  LiveVoiceProvider,
} from "../../core/live-voice-providers";
import { withSyncLock } from "../../core/lock";
import { log } from "../../core/log";
import { isPathInAppState } from "../../core/platform";
import { writePrivate } from "../../core/secret";
import { readSettings, writeSettings } from "../../core/settings";
import { LiveVoiceChoices, Settings } from "../../core/settings-schema";
import { withdrawRequestsByLife } from "../../memory/needs-owner/submit-owner-request";

// One-time (his yes of 31 Dec 2026): Gemini Live and ChatGPT Live were plugins. Their keys and how he set them become
// Life's own, then the two plugins go. Life's start runs it (`startup-admission.ts`), on Life.app's own state alone.
// Every file is read before anything is written, and copied before anything is removed. Stopped anywhere, the next start
// goes on: what the new place holds already is never replaced. No error or log line here holds a file's text: it may be a key.

const OLD: Record<LiveVoiceProvider, { id: string; secret: string }> = {
  gemini: { id: "gemini-live", secret: "GEMINI_API_KEY" },
  openai: { id: "chatgpt-live", secret: "OPENAI_API_KEY" },
};
const PROVIDERS: readonly LiveVoiceProvider[] = ["openai", "gemini"];
const BACKUP_PREFIX = "live-voice-plugins-";
/** The copy holds his keys: it goes once nobody would need it. */
const BACKUP_KEPT_MS = 30 * DAY;

/** The plugins' own state, as it was when they went. Whatever else it holds stays. */
const PluginsState = z.looseObject({
  disabled: z.array(z.string()),
  installs: z.record(z.string(), z.string()).optional(),
  pendingApproval: z
    .record(z.string(), z.looseObject({ requestId: z.string() }))
    .optional(),
});

const WITHDRAWN =
  "Gemini is now a choice in Life's own live voice settings, so there is no plugin to add.";

const pathsOf = (stateDir: string) => ({
  backups: join(stateDir, "migrations-backup"),
  data: join(stateDir, "plugin-data"),
  keys: join(stateDir, "live-voice-keys.json"),
  plugins: join(stateDir, "plugins"),
  secrets: join(stateDir, "plugin-secrets"),
  settings: join(stateDir, "settings.json"),
});

/** What is stored of one old plugin: its folder, its settings and its keys. */
const storedOf = (stateDir: string, id: string) => {
  const { data, plugins, secrets } = pathsOf(stateDir);
  return [join(plugins, id), join(data, id), join(secrets, `${id}.json`)];
};

const isStored = (stateDir: string, id: string): boolean =>
  storedOf(stateDir, id).some(
    (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined
  );

export const needsLiveVoiceConversion = (stateDir: string): boolean =>
  PROVIDERS.some((p) => isStored(stateDir, OLD[p].id));

function readObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  let stored: unknown;
  try {
    stored = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    stored = undefined;
  }
  if (!isObject(stored)) throw new Error(`${path} can't be read`);
  return stored;
}

/** The choices the plugin would have used: one it refused read its default, which is Life's too. */
const choicesOf = (stored: Record<string, unknown>): LiveVoiceChoices =>
  Object.fromEntries(
    Object.entries(LiveVoiceChoices.shape).flatMap(([key, field]) => {
      const value = field.safeParse(stored[key]);
      return value.success && value.data !== undefined
        ? [[key, value.data]]
        : [];
    })
  );

function readState(plugins: string): z.infer<typeof PluginsState> {
  const path = join(plugins, "state.json");
  if (!existsSync(path)) return { disabled: [] };
  const state = PluginsState.safeParse(readObject(path));
  if (!state.success) throw new Error(`${path} can't be read`);
  return state.data;
}

/** Marks the plugins off first, so a folder that can't be removed never runs again beside Life's own live voice. */
function remove(
  stateDir: string,
  ids: readonly string[],
  afterFolders: () => void
): void {
  const { plugins } = pathsOf(stateDir);
  const path = join(plugins, "state.json");
  const without = <T>(entries: Record<string, T> | undefined) => {
    const kept = Object.entries(entries ?? {}).filter(
      ([id]) => !ids.includes(id)
    );
    return kept.length === 0 ? undefined : Object.fromEntries(kept);
  };
  const deleteAt = (stored: string) => {
    rmSync(stored, { force: true, maxRetries: 3, recursive: true });
  };
  withSyncLock(join(plugins, "state.lock"), () => {
    const state = readState(plugins);
    const others = state.disabled.filter((id) => !ids.includes(id));
    writeJson(path, { ...state, disabled: [...others, ...ids] });
    for (const id of ids) deleteAt(join(plugins, id));
    afterFolders();
    writeJson(path, {
      ...state,
      disabled: others,
      installs: without(state.installs),
      pendingApproval: without(state.pendingApproval),
    });
  });
  for (const stored of ids.flatMap((id) => storedOf(stateDir, id))) {
    deleteAt(stored);
  }
}

function readOld(stateDir: string) {
  const { data, plugins, secrets } = pathsOf(stateDir);
  const state = readState(plugins);
  return PROVIDERS.filter((p) => isStored(stateDir, OLD[p].id)).map(
    (provider) => {
      const { id, secret } = OLD[provider];
      const key = readObject(join(secrets, `${id}.json`))[secret];
      const pending = state.pendingApproval?.[id];
      const isInstalled = existsSync(join(plugins, id));
      return {
        choices: choicesOf(readObject(join(data, id, "settings.json"))),
        id,
        isInstalled,
        isOn:
          isInstalled &&
          state.installs?.[id] !== undefined &&
          pending === undefined &&
          !state.disabled.includes(id),
        key: typeof key === "string" && key.trim() !== "" ? key.trim() : null,
        provider,
        request: pending?.requestId,
      };
    }
  );
}

/** Every file at or under `path`; a link is not followed, and goes with its folder. */
function filesAt(path: string): string[] {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) return [];
  if (info.isFile()) return [path];
  return info.isDirectory()
    ? readdirSync(path).flatMap((name) => filesAt(join(path, name)))
    : [];
}

/** Copies the two plugins whole, and compares the copy byte for byte. */
function backUp(stateDir: string, ids: readonly string[], at: number): void {
  const { backups, plugins } = pathsOf(stateDir);
  const folder = join(backups, `${BACKUP_PREFIX}${at}`);
  const files = [
    ...filesAt(join(plugins, "state.json")),
    ...ids.flatMap((id) => storedOf(stateDir, id).flatMap(filesAt)),
  ];
  for (const file of files) {
    writePrivate(join(folder, relative(stateDir, file)), readFileSync(file));
  }
  for (const file of files) {
    const copy = readFileSync(join(folder, relative(stateDir, file)));
    if (!copy.equals(readFileSync(file))) {
      throw new Error(`the copy of ${file} is not the same`);
    }
  }
}

function writeSettingsOf(
  path: string,
  olds: ReturnType<typeof readOld>
): Settings["liveVoice"] {
  return withSyncLock(join(path, "..", "settings.lock"), () => {
    const now = readSettings(path);
    const wasOn = olds.find((o) => o.isOn)?.provider;
    const provider =
      now.liveVoice?.provider ??
      wasOn ??
      // Both switched off is his choice too.
      (olds.some((o) => o.isInstalled) ? "off" : undefined);
    const next = Settings.parse({
      ...now,
      liveVoice: {
        ...Object.fromEntries(
          olds
            .map(
              (o) =>
                [
                  o.provider,
                  { ...o.choices, ...now.liveVoice?.[o.provider] },
                ] as const
            )
            .filter(([, choices]) => Object.keys(choices).length > 0)
        ),
        ...Object.fromEntries(
          PROVIDERS.filter((p) => !olds.some((o) => o.provider === p)).flatMap(
            (p) =>
              now.liveVoice?.[p] === undefined ? [] : [[p, now.liveVoice[p]]]
          )
        ),
        ...(provider === undefined ? {} : { provider }),
      },
    });
    if (!isDeepStrictEqual(next, now)) writeSettings(path, next);
    return next.liveVoice;
  });
}

export function convertLiveVoicePlugins(
  stateDir: string,
  {
    now = realTime,
    // The stops a test makes: after each step.
    after = () => undefined,
    withdraw = withdrawRequestsByLife,
  }: {
    after?: (
      step: "backup" | "keys" | "settings" | "withdrawn" | "folders"
    ) => void;
    now?: () => number;
    withdraw?: (ids: readonly string[], why: string) => unknown;
  } = {}
): void {
  if (isPathInAppState(stateDir)) {
    throw new Error("a checkout never converts Life.app's live state");
  }
  const { keys: keysPath, settings } = pathsOf(stateDir);
  const olds = readOld(stateDir);
  if (olds.length === 0) return;
  const held = readLiveVoiceKeys(keysPath);
  readSettings(settings);

  backUp(
    stateDir,
    olds.map((o) => o.id),
    now()
  );
  after("backup");

  const keys: LiveVoiceKeys = {
    ...Object.fromEntries(
      olds.flatMap((o) => (o.key === null ? [] : [[o.provider, o.key]]))
    ),
    ...held,
  };
  writeLiveVoiceKeys(keys, keysPath);
  after("keys");
  const written = writeSettingsOf(settings, olds);
  after("settings");

  if (
    !isDeepStrictEqual(readLiveVoiceKeys(keysPath), keys) ||
    !isDeepStrictEqual(readSettings(settings).liveVoice, written)
  ) {
    throw new Error("his live voice was not written as read");
  }

  withdraw(
    olds.flatMap((o) => (o.request === undefined ? [] : [o.request])),
    WITHDRAWN
  );
  after("withdrawn");
  remove(
    stateDir,
    olds.map((o) => o.id),
    () => {
      after("folders");
    }
  );
  log("live-voice.plugins-converted", {
    keys: olds.filter((o) => o.key !== null).length,
    plugins: olds.map((o) => o.id),
  });
}

/** Removes the copies past their time. */
export function sweepLiveVoiceBackups(stateDir: string, now: number): void {
  const { backups } = pathsOf(stateDir);
  if (!existsSync(backups) || isPathInAppState(backups)) return;
  for (const name of readdirSync(backups)) {
    if (!name.startsWith(BACKUP_PREFIX)) continue;
    const at = Number(name.slice(BACKUP_PREFIX.length));
    if (!Number.isFinite(at) || now - at < BACKUP_KEPT_MS) continue;
    try {
      rmSync(join(backups, name), { force: true, recursive: true });
    } catch (error) {
      log("run.error", {
        error: error instanceof Error ? error.name : "error",
        step: "live-voice-backup-sweep",
      });
    }
  }
}
