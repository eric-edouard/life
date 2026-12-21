import { describe, expect, test as it, onTestFinished } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { supervisedOf } from "./supervised";
import type { VoiceInputs, VoicePaths } from "./voice";
import {
  canRunVoiceServerOf,
  passedWith,
  recordingsEnvOf,
  serverEnvOf,
  VOICE_LAUNCHES,
} from "./voice";

const at: VoicePaths = {
  codexRoot: "/app/codex-component",
  helpers: "/app/Helpers",
  resources: "/app/Resources",
  serverEnv: "/s/server.env",
  support: "/s",
};

const extra = {
  ELEVENLABS_API_KEY: "el-override",
  ELEVENLABS_WEBHOOK_ID: "whid",
  ELEVENLABS_WEBHOOK_SECRET: "whsec",
  KEEP: "k",
  LIFE_CLOUD_SPEECH_SCOPE: "mai",
  OPENROUTER_API_KEY: "sk-or-override",
};

const inputs = (o: Partial<VoiceInputs> = {}): VoiceInputs => ({
  at,
  backups: false,
  build: "b1",
  capable: false,
  extra: {},
  publicUrl: "http://127.0.0.1:47613",
  secrets: {},
  speakers: false,
  windows: false,
  ...o,
});

const inspectCloudEnv = (o: Partial<VoiceInputs>) => {
  const env = passedWith(serverEnvOf(inputs({ extra, ...o })));
  return {
    el: env.ELEVENLABS_API_KEY ?? env.ELEVENLABS_WEBHOOK_SECRET,
    keep: env.KEEP,
    key: env.OPENROUTER_API_KEY,
    scope: env.LIFE_CLOUD_SPEECH_SCOPE,
  };
};

describe("voice cloud env gating", (): void => {
  it("passes OPENROUTER_API_KEY and LIFE_CLOUD_SPEECH_SCOPE only with explicit hybrid (capable) or mai", (): void => {
    const prevKey = Bun.env.OPENROUTER_API_KEY;
    const prevScope = Bun.env.LIFE_CLOUD_SPEECH_SCOPE;
    Bun.env.OPENROUTER_API_KEY = "sk-or-inherited";
    Bun.env.LIFE_CLOUD_SPEECH_SCOPE = "mai";
    const closed = {
      el: undefined,
      keep: "k",
      key: undefined,
      scope: undefined,
    };
    try {
      expect([
        inspectCloudEnv({ capable: true, openRouterKey: "sk-or-real" }),
        inspectCloudEnv({
          capable: true,
          openRouterKey: "sk-or-real",
          transcriber: "local",
        }),
        inspectCloudEnv({
          capable: false,
          openRouterKey: "sk-or-real",
          transcriber: "hybrid",
        }),
        inspectCloudEnv({ capable: true, transcriber: "hybrid" }),
        inspectCloudEnv({ capable: false, transcriber: "mai" }),
        inspectCloudEnv({
          capable: true,
          openRouterKey: "sk-or-real",
          transcriber: "hybrid",
        }),
        inspectCloudEnv({
          capable: false,
          openRouterKey: "sk-or-real",
          transcriber: "mai",
        }),
      ]).toStrictEqual([
        closed,
        closed,
        closed,
        closed,
        closed,
        { el: undefined, keep: "k", key: "sk-or-real", scope: "hybrid" },
        { el: undefined, keep: "k", key: "sk-or-real", scope: "mai" },
      ]);
    } finally {
      Bun.env.OPENROUTER_API_KEY = prevKey;
      Bun.env.LIFE_CLOUD_SPEECH_SCOPE = prevScope;
    }
  });
});

const existingArchive = async (): Promise<string> => {
  const support = await mkdtemp(join(tmpdir(), "voice-history-"));
  onTestFinished(() => rm(support, { force: true, recursive: true }));
  await writeFile(recordingsEnvOf(support).DATABASE_PATH, "archive fixture");
  return support;
};

describe("voice cloud launch gating", (): void => {
  it.each([false, true])(
    "voice-archive-without-cloud: existing history can launch without granting transcription (Windows %s)",
    async (windows): Promise<void> => {
      const support = await existingArchive();
      const host = inputs({
        at: { ...at, support },
        windows,
        extra,
        openRouterKey: "sk-or-unrelated",
      });
      const commands = supervisedOf({
        agentService: false,
        canRunVoiceServer: canRunVoiceServerOf(host),
        windows,
      });
      expect(
        commands.some((args) => args.join(" ") === "voice run server")
      ).toBe(windows);
      const launch = VOICE_LAUNCHES.server(host);
      expect(launch).toMatchObject({ env: recordingsEnvOf(support) });
      if (typeof launch !== "object") {
        throw new TypeError("archive server unavailable");
      }
      expect([
        launch.env.OPENROUTER_API_KEY,
        launch.env.LIFE_CLOUD_SPEECH_SCOPE,
        launch.env.IDENTITY_URL,
      ]).toStrictEqual([undefined, undefined, undefined]);
    }
  );
  it("new installs without local speech need authorized MAI, capable local launches stay key-free", (): void => {
    const localLaunch = VOICE_LAUNCHES.server(
      inputs({ capable: true, secrets: {}, speakers: false })
    );
    expect([
      VOICE_LAUNCHES.server(inputs({ capable: false, secrets: {} })),
      VOICE_LAUNCHES.server(
        inputs({ capable: false, secrets: {}, transcriber: "mai" })
      ),
      typeof localLaunch === "object" && localLaunch.env.OPENROUTER_API_KEY,
      typeof localLaunch === "object" &&
        localLaunch.env.LIFE_CLOUD_SPEECH_SCOPE,
    ]).toStrictEqual([
      expect.stringContaining("OpenRouter"),
      expect.stringContaining("Connect OpenRouter"),
      undefined,
      undefined,
    ]);
  });
});

describe("remote dictation launch gating", (): void => {
  const remoteEnvKey = "LIFE_REMOTE_DICTATION_GRANTED";
  it("fresh host without local speech or archive can launch for remote dictation without widening Pendant cloud scope", (): void => {
    const host = inputs({
      capable: false,
      extra: { ...extra, [remoteEnvKey]: "1" },
      openRouterKey: "sk-or-remote",
      phoneDictation: "remote",
      transcriber: "local",
    });
    expect(canRunVoiceServerOf(host)).toBe(true);
    const launch = VOICE_LAUNCHES.server(host);
    if (typeof launch !== "object") {
      throw new TypeError("remote dictation server unavailable");
    }
    expect(launch.env.OPENROUTER_API_KEY).toBe("sk-or-remote");
    expect(launch.env[remoteEnvKey]).toBe("1");
    expect(launch.env.LIFE_CLOUD_SPEECH_SCOPE).toBeUndefined();

    const localEnv = serverEnvOf(
      inputs({
        capable: true,
        extra: { ...extra, [remoteEnvKey]: "1" },
        openRouterKey: "sk-or-remote",
        phoneDictation: "host",
        transcriber: "local",
      })
    );
    expect(localEnv[remoteEnvKey]).toBeUndefined();
    expect(localEnv.OPENROUTER_API_KEY).toBeUndefined();
  });
});

describe("Hey Life wake clip gating", (): void => {
  const grantKey = "LIFE_WAKE_CLIP_GRANTED";
  it("grants the wake clip's MAI send, with the key, only on his `mai` choice and a key; never from server.env", (): void => {
    const envOf = (o: Partial<VoiceInputs>) =>
      serverEnvOf(
        inputs({
          capable: true,
          extra: { ...extra, [grantKey]: "1" },
          openRouterKey: "sk-or-wake",
          transcriber: "local",
          ...o,
        })
      );
    const granted = envOf({ heyLifeTranscriber: "mai" });
    expect([
      granted[grantKey],
      granted.OPENROUTER_API_KEY,
      granted.LIFE_CLOUD_SPEECH_SCOPE,
    ]).toEqual(["1", "sk-or-wake", undefined]);
    for (const env of [
      envOf({}),
      envOf({ heyLifeTranscriber: "local" }),
      envOf({ heyLifeTranscriber: "mai", openRouterKey: undefined }),
    ]) {
      expect([env[grantKey], env.OPENROUTER_API_KEY]).toEqual([
        undefined,
        undefined,
      ]);
    }
  });
});

describe("Windows voice-server runtime env", (): void => {
  it("passes standard Windows system env vars through passedWith when present", (): void => {
    const winVars: Record<string, string> = {
      APPDATA: "C:\\Users\\ada\\AppData\\Roaming",
      COMSPEC: "C:\\Windows\\system32\\cmd.exe",
      LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Users\\ada\\AppData\\Local\\Temp",
      TMP: "C:\\Users\\ada\\AppData\\Local\\Temp",
      USERPROFILE: "C:\\Users\\ada",
      WINDIR: "C:\\Windows",
    };
    const prev = new Map<string, string | undefined>();
    for (const [k, v] of Object.entries(winVars)) {
      prev.set(k, process.env[k]);
      process.env[k] = v;
    }
    try {
      const env = passedWith(serverEnvOf(inputs({ windows: true })));
      for (const [k, v] of Object.entries(winVars)) {
        expect(env[k]).toBe(v);
      }
    } finally {
      for (const [k, v] of prev) {
        if (v === undefined) {
          Reflect.deleteProperty(process.env, k);
        } else {
          process.env[k] = v;
        }
      }
    }
  });
});
