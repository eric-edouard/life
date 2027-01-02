import { describe, expect, test as it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";

import { EMBEDDER_URL } from "../../core/embedder";
import { recentEvents } from "../../core/log";
import { SECRETS } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { thrownErrorOf } from "../../core/thrown-error";
import {
  call,
  readVoiceSecrets,
  VOICE_SERVER_NOT_READY,
  VOICE_SERVER_SECRETS_UNREADABLE,
  VoiceServerConfigError,
} from "../../voice-server/voice-server-call";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { plistOf } from "../platform/launchd-mac";
import { identityEnvOf } from "../platform/speech-install";
import type { VoiceInputs, VoicePaths } from "./voice";
import {
  embedderArgsOf,
  embedderBinaryPath,
  isVoiceAnswering,
  jobArgsOf,
  mintVoiceSecrets,
  pairLinkOf,
  prepareVoiceSecrets,
  readVoiceFingerprint,
  removeRetiredVoiceJob,
  recordingsEnvOf,
  serverEnvOf,
  startVoiceChildren,
  VOICE_LAUNCHES,
  voiceLineOf,
  voiceRun,
  voiceStart,
  voiceStatus,
} from "./voice";
import { recordingsLineOf } from "./voice-recordings-export";

/** 32 random bytes, base64url without padding. */
const platform: typeof import("../../core/platform") =
  await import("../../core/platform");
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const at: VoicePaths = {
  helpers: "/app/Helpers",
  resources: "/app/Resources",
  serverEnv: "/s/server.env",
  support: "/s",
};
const inputs = (o: Partial<VoiceInputs> = {}): VoiceInputs => ({
  at,
  backups: false,
  build: "b1",
  capable: false,
  extra: {},
  publicUrl: "http://127.0.0.1:47613",
  recognizes: false,
  secrets: {},
  speakers: false,
  windows: false,
  ...o,
});
const VOICE_SECRETS = SECRETS.voiceSecrets;
const minted = {
  identitySecret: "made-up-identity-secret",
};
/** Life's backup, as `readBackupTarget` gives it. */
const backup = {
  password: "made-up-restic-password",
  repository: "/cloud/Life backup/restic",
};

it("the server gets hashes, never tokens, never ElevenLabs keys, and listens on loopback", (): void => {
  const env = serverEnvOf(
    inputs({
      at: { ...at, support: "/tmp/voice" },
      capable: true,
      extra: {
        DEVICE_TOKEN_HASH: "stale",
        LIFE_TOKEN_HASH: "stale",
        VOICE_PROXY_TOKEN_HASH: "stale",
      },
      openRouterKey: "sk-or-made-up",
      publicUrl: "https://life.example/voice",
      secrets: {
        voiceProxyToken: "phone-token",
        elevenLabsKey: "el-legacy",
        lifeToken: "life-token",
      },
      transcriber: "hybrid",
    })
  );
  expect(env.VOICE_PROXY_TOKEN_HASH).toBeUndefined();
  expect(env.DATABASE_PATH).toBe("/tmp/voice/archive.sqlite");
  expect(env.AUDIO_DIR).toBe("/tmp/voice/audio");
  expect(env.LISTEN_HOST).toBe("127.0.0.1");
  expect(env.PUBLIC_BASE_URL).toBe("https://life.example/voice");
  expect(env.DEVICE_TOKEN_HASH).toBe(sha("phone-token"));
  expect(env.LIFE_TOKEN_HASH).toBe(sha("life-token"));
  expect(env.CORRECTIONS_TOKEN_HASH).toBeUndefined();
  expect(env.ELEVENLABS_API_KEY).toBeUndefined();
  expect(env.OPENROUTER_API_KEY).toBe("sk-or-made-up");
  expect(env.LIFE_CLOUD_SPEECH_SCOPE).toBe("hybrid");
  expect(Object.values(env).some((v) => v.includes("token"))).toBe(false);
});

it("the server starts with his choice of what is kept of recordings, and with nothing while he never made one", (): void => {
  const extra = { LIFE_RECORDING_CHOICE: "stale" };
  expect(serverEnvOf(inputs({ extra }))).not.toHaveProperty(
    "LIFE_RECORDING_CHOICE"
  );
  const recordingChoice = {
    at: "2026-01-05T09:00:00.000Z",
    audio: "words",
    revision: 3,
    voices: "everyone",
  } as const;
  const env = serverEnvOf(inputs({ extra, recordingChoice }));
  expect(JSON.parse(env.LIFE_RECORDING_CHOICE ?? "")).toEqual(recordingChoice);
});

it("on Windows voice launches the server and the local llama-server.exe embedder when its model is ready", (): void => {
  const win = (o: Partial<VoiceInputs> = {}) =>
    inputs({
      openRouterKey: "sk-or-win",
      transcriber: "mai",
      windows: true,
      ...o,
    });
  const server = VOICE_LAUNCHES.server(win());
  const mac = VOICE_LAUNCHES.server(inputs({ capable: true }));
  const winEmbedder = VOICE_LAUNCHES.embedder(
    win({ embedderModelPath: "C:\\models\\embed.gguf" })
  );
  const macEmbedder = VOICE_LAUNCHES.embedder(
    inputs({ embedderModelPath: "/models/embed.gguf" })
  );
  expect([
    VOICE_LAUNCHES.identity(win()),
    VOICE_LAUNCHES.embedder(win()),
    typeof winEmbedder === "object" && winEmbedder.binary,
    typeof winEmbedder === "object" && winEmbedder.args,
    typeof macEmbedder === "object" && macEmbedder.binary,
    typeof VOICE_LAUNCHES.server(
      inputs({ openRouterKey: "sk-or-win", windows: true })
    ),
    typeof VOICE_LAUNCHES.server(
      inputs({
        openRouterKey: "sk-or-win",
        transcriber: "hybrid",
        windows: true,
      })
    ),
    typeof server === "object" && server.binary,
    typeof server === "object" && server.args,
    typeof server === "object" && server.env.BUN_BE_BUN,
    typeof server === "object" && server.env.LIFE_CLOUD_SPEECH_SCOPE,
    typeof mac === "object" && mac.binary,
    typeof mac === "object" && mac.args,
    typeof mac === "object" && mac.env.BUN_BE_BUN,
    typeof mac === "object" && mac.env.OPENROUTER_API_KEY,
  ]).toStrictEqual([
    undefined,
    undefined,
    join(at.helpers, "llama", "llama-server.exe"),
    embedderArgsOf("C:\\models\\embed.gguf", true),
    join(at.helpers, "llama", "llama-server"),
    "object",
    "object",
    join(at.helpers, "bun.exe"),
    [
      `--config=${join(at.resources, "voice-server", "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      join(at.resources, "voice-server", "index.js"),
    ],
    undefined,
    "mai",
    join(at.helpers, "bun"),
    [
      `--config=${join(at.resources, "voice-server", "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      join(at.resources, "voice-server", "index.js"),
    ],
    undefined,
    undefined,
  ]);
});

it("a Windows start writes no job and removes none: the host keeps voice's server itself", async (): Promise<void> => {
  const support = mkdtempSync(join(tmpdir(), "voice-support-"));
  const kept: string[] = [];
  const stopped: string[] = [];
  const o = {
    keep: (job: string) => {
      kept.push(job);
      return Promise.resolve();
    },
    loaded: () => Promise.resolve(true),
    stop: (job: string) => {
      stopped.push(job);
      return Promise.resolve();
    },
  };
  try {
    // What `readVoiceInputs` reads on Windows: the server alone, so nothing claims a helper is running.
    expect(
      await startVoiceChildren(
        inputs({
          at: { ...at, support },
          openRouterKey: "sk-or-win",
          transcriber: "mai",
          windows: true,
        }),
        o
      )
    ).toStrictEqual({
      embedder: "off",
      identity: "off",
      server: "running",
    });
    expect(kept).toStrictEqual([]);
    expect(stopped).toStrictEqual([]);
  } finally {
    rmSync(support, { force: true, recursive: true });
  }
});

it("the embedder listens where Life embeds, with inputs no longer than core/embedder.ts sends", (): void => {
  const args = embedderArgsOf("/m.gguf");
  expect(args).toContain("/m.gguf");
  expect(args).toContain("127.0.0.1");
  expect(args).toContain(new URL(EMBEDDER_URL).port);
  // EMBEDDED_BYTES is this, less room for BOS and EOS.
  expect(args.join(" ")).toContain("--ubatch-size 2048");
  expect(embedderBinaryPath("/helpers", false)).toBe(
    join("/helpers", "llama", "llama-server")
  );
  expect(embedderBinaryPath("/helpers", true)).toBe(
    join("/helpers", "llama", "llama-server.exe")
  );
  expect(embedderArgsOf("/m.gguf", false)).toContain("--n-gpu-layers");
  expect(embedderArgsOf("/m.gguf", true)).not.toContain("--n-gpu-layers");
});

it("voiceRun refuses embedder cleanly when no model or binary is installed", async (): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "voice-embedder-refuse-"));
  const at = {
    helpers: join(dir, "helpers"),
    resources: join(dir, "resources"),
    serverEnv: join(dir, "server.env"),
    support: join(dir, "support"),
  };
  try {
    expect(await voiceRun("embedder", at)).toStrictEqual({
      reason: "off",
      state: "refused",
    });
    const withModel = {
      at,
      backups: false,
      build: "1",
      capable: true,
      embedderModelPath: join(dir, "model.gguf"),
      extra: {},
      publicUrl: "http://127.0.0.1:1/voice",
      recognizes: true,
      secrets: {},
      speakers: true,
      windows: true,
    };
    expect(
      await voiceRun("embedder", at, () => Promise.resolve(withModel))
    ).toStrictEqual({
      reason: "embedder binary not installed",
      state: "refused",
    });
    expect(
      await readVoiceFingerprint("embedder", at, () =>
        Promise.resolve(withModel)
      )
    ).toBeString();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("minting fills only the missing secrets, keeps every key voice doesn't own, and writes an owner-only file once", (): void => {
  try {
    mkdirSync(dirname(VOICE_SECRETS), { recursive: true });
    writeFileSync(
      VOICE_SECRETS,
      JSON.stringify({
        deviceToken: "old",
        claudeToken: "claude",
        future: 1,
        macToken: "kept",
      }),
      { mode: 0o600 }
    );
    const secrets = mintVoiceSecrets();
    expect(secrets.deviceToken).toBeUndefined();
    expect(secrets.macToken).toBe("kept");
    expect(secrets.claudeToken).toBe("claude");
    expect(secrets.future).toBe(1);
    for (const k of [
      "voiceProxyToken",
      "lifeToken",
      "identitySecret",
      "pairedPhoneCheckToken",
    ]) {
      expect(String(secrets[k])).toMatch(TOKEN);
    }
    // Life's own secret (`SECRETS.backupKey`), never voice's.
    expect(secrets.resticPassword).toBeUndefined();
    expect(readVoiceSecrets()).toStrictEqual(secrets);
    expect(statSync(VOICE_SECRETS).mode.toString(8)).toEndWith("600");
    expect(mintVoiceSecrets()).toStrictEqual(secrets);
    chmodSync(VOICE_SECRETS, 0o644);
    expect(() => mintVoiceSecrets()).toThrow("readable by others");
  } finally {
    rmSync(VOICE_SECRETS, { force: true });
  }
});

it("the owner's server.env goes under voice's own, and strips retired Resend alert keys", (): void => {
  const kind = "PRIVATE KEY";
  const fakeKey = `-----BEGIN ${kind}-----\nabc=\n-----END ${kind}-----`;
  const extra = parseEnv(`# the owner's extras
RESEND_API_KEY='re_123'
ALERT_EMAIL_FROM='Life <alerts@example.test>'
ALERT_EMAIL_TO='owner@example.test'
export IDENTITY_SECRET="a secret with spaces"
PORT=1
APNS_PRIVATE_KEY='${fakeKey}'
EMPTY=
`);
  expect(extra.RESEND_API_KEY).toBe("re_123");
  expect(extra.IDENTITY_SECRET).toBe("a secret with spaces");
  expect(extra.APNS_PRIVATE_KEY).toBe(fakeKey);
  expect(extra.EMPTY).toBe("");
  // A line inside a quoted value is not a key.
  expect(extra.abc).toBeUndefined();
  const env = serverEnvOf(
    inputs({
      build: "abc1234",
      capable: true,
      extra: { ...extra, BUILD_SHA: "stale" },
    })
  );
  expect(env.RESEND_API_KEY).toBeUndefined();
  expect(env.ALERT_EMAIL_FROM).toBeUndefined();
  expect(env.ALERT_EMAIL_TO).toBeUndefined();
  expect(env.APNS_PRIVATE_KEY).toBe(fakeKey);
  expect(env.PORT).toBe("47613");
  expect(env.BUILD_SHA).toBe("abc1234");
});

it("restic gets Life's own backup target, and only when there is one", (): void => {
  // Switched on with no Life backup to snapshot into: nothing to give restic.
  const unwritten = serverEnvOf(inputs({ backups: true, secrets: minted }));
  expect(unwritten.RESTIC_PASSWORD).toBeUndefined();
  expect(unwritten.RESTIC_REPOSITORY).toBeUndefined();
  const on = serverEnvOf(inputs({ backup, backups: true, secrets: minted }));
  expect(on.RESTIC_PASSWORD).toBe(backup.password);
  expect(on.RESTIC_BINARY).toBe("/app/Helpers/restic");
  expect(on.RESTIC_REPOSITORY).toBe(backup.repository);
});

it("export and import get only the recordings", (): void => {
  expect(recordingsEnvOf("/s")).toStrictEqual({
    AUDIO_DIR: "/s/audio",
    DATABASE_PATH: "/s/archive.sqlite",
  });
});

describe("local speech", (): void => {
  it("speaker recognition shares one secret with the server on loopback, and server.env can't turn it or restic on", (): void => {
    const off = serverEnvOf(inputs({ secrets: minted }));
    expect(off.IDENTITY_URL).toBeUndefined();
    expect(off.IDENTITY_SECRET).toBeUndefined();
    const leftover = serverEnvOf(
      inputs({
        extra: parseEnv(
          "IDENTITY_SECRET=old\nIDENTITY_URL=http://old:8000\nRESTIC_PASSWORD=old"
        ),
        secrets: minted,
      })
    );
    expect(leftover.IDENTITY_URL).toBeUndefined();
    expect(leftover.IDENTITY_SECRET).toBeUndefined();
    expect(leftover.RESTIC_PASSWORD).toBeUndefined();
    const on = serverEnvOf(
      inputs({
        capable: true,
        secrets: minted,
        speakers: true,
        speechModelsConsent: true,
      })
    );
    const service = identityEnvOf("/s/identity", minted);
    expect(on.IDENTITY_URL).toBe("http://127.0.0.1:47614");
    expect(on.IDENTITY_URL).toBe(`http://${service.HOST}:${service.PORT}`);
    expect(on.IDENTITY_SECRET).toBe(minted.identitySecret);
    expect(service.IDENTITY_SECRET).toBe(minted.identitySecret);
    expect(service.UV_PROJECT_ENVIRONMENT).toBe("/s/identity/venv");
    expect(service.MODEL_DIR).toBe("/s/identity/model");
    expect(service.UV_PYTHON_PREFERENCE).toBe("only-managed");
    expect(service.HF_HOME).toBe("/s/identity/hf");
    expect(service.HF_HUB_DISABLE_IMPLICIT_TOKEN).toBe("1");
    expect(service.HF_HUB_DISABLE_TELEMETRY).toBe("1");
    expect(service.DO_NOT_TRACK).toBe("1");
    expect(service.PYTHONNOUSERSITE).toBe("1");
    expect(service.UV_NO_CONFIG).toBe("1");
  });

  it("a computer too small to transcribe recognizes voices once the cloud transcribes, and tells the server it hears no words", (): void => {
    const cloud = (o: Partial<VoiceInputs> = {}) =>
      inputs({
        openRouterKey: "test-key",
        recognizes: true,
        secrets: minted,
        speakers: true,
        speechModelsConsent: true,
        transcriber: "mai",
        ...o,
      });
    const env = serverEnvOf(cloud());
    expect(env.IDENTITY_URL).toBe("http://127.0.0.1:47614");
    expect(env.IDENTITY_SECRET).toBe(minted.identitySecret);
    expect(env.IDENTITY_TRANSCRIPTION).toBe("off");
    expect(env.IDENTITY_RECOGNITION).toBeUndefined();
    expect(VOICE_LAUNCHES.identity(cloud())).toMatchObject({
      env: { LIFE_SPEECH_MODE: "recognition" },
    });
    for (const none of [
      { speakers: false },
      { recognizes: false },
      { transcriber: "local" as const },
      { transcriber: undefined },
      { openRouterKey: undefined },
    ]) {
      expect(VOICE_LAUNCHES.identity(cloud(none))).toBeUndefined();
    }
    // A Mac that can transcribe keeps the whole service on cloud transcription too: it hears dictation.
    const full = cloud({ capable: true });
    expect(serverEnvOf(full).IDENTITY_TRANSCRIPTION).toBeUndefined();
    expect(VOICE_LAUNCHES.identity(full)).not.toMatchObject({
      env: { LIFE_SPEECH_MODE: "recognition" },
    });
    expect(VOICE_LAUNCHES.identity(full)).toBeDefined();
    // A Windows PC with Parakeet installed also hears dictation (`WINDOWS_HOST.hearsDictation = true`, #5995),
    // so cloud transcription keeps full speech; without Parakeet (`capable: false`), it only recognizes.
    expect(
      serverEnvOf(cloud({ capable: true, windows: true }))
        .IDENTITY_TRANSCRIPTION
    ).toBeUndefined();
    expect(
      serverEnvOf(cloud({ capable: false, windows: true }))
        .IDENTITY_TRANSCRIPTION
    ).toBe("off");
  });

  it.each(["local", "hybrid"] as const)(
    "keeps Parakeet available in %s mode with speaker recognition off",
    (transcriber): void => {
      const input = inputs({
        capable: true,
        speakers: false,
        speechModelsConsent: true,
        transcriber,
        secrets: minted,
        openRouterKey: "test-key",
        extra: parseEnv("IDENTITY_RECOGNITION=on"),
      });
      expect(VOICE_LAUNCHES.identity(input)).toBeDefined();
      const env = serverEnvOf(input);
      expect(env.IDENTITY_RECOGNITION).toBe("off");
      expect(env.IDENTITY_URL).toBe("http://127.0.0.1:47614");
      expect(env.IDENTITY_SECRET).toBe(minted.identitySecret);
    }
  );
});

it.each([
  ["that transcribes", true],
  ["too small to, which recognizes voices once the cloud transcribes", false],
])(
  "start on a Mac %s restarts a job only when its plist changed, stops one that can't run, and puts no secret in a plist",
  async (_, capable): Promise<void> => {
    const spies = [
      spyOn(hostPlatform, "isCapableHere").mockReturnValue(capable),
      spyOn(hostPlatform, "canRecognizeHere").mockReturnValue(true),
    ];
    const support = mkdtempSync(join(tmpdir(), "voice-support-"));
    const paths = { ...at, serverEnv: join(support, "server.env"), support };
    const kept: string[] = [];
    const stopped: string[] = [];
    const o = {
      keep: (job: string, dir: string, args: string[]) => {
        const { path, text } = plistOf(job, dir, args);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        kept.push(job);
        return Promise.resolve();
      },
      loaded: () => Promise.resolve(true),
      stop: (job: string) => {
        stopped.push(job);
        return Promise.resolve();
      },
    };
    const prevKey = Bun.env.OPENROUTER_API_KEY;
    Bun.env.OPENROUTER_API_KEY = "";
    try {
      rmSync(VOICE_SECRETS, { force: true });
      Bun.env.OPENROUTER_API_KEY = "sk-or-secret-test";
      setSettings({ voice: { speakers: false, speechModelsConsent: true } });
      const withoutChoice = await voiceStart(paths, o);
      expect([withoutChoice.server, kept, stopped]).toStrictEqual(
        capable
          ? [
              "restarted",
              ["voice-server", "voice-identity"],
              ["voice-embedder"],
            ]
          : [
              "restarted",
              ["voice-server"],
              ["voice-identity", "voice-embedder"],
            ]
      );
      kept.length = 0;
      stopped.length = 0;
      setSettings({
        voice: {
          speakers: true,
          speechModelsConsent: true,
          transcriber: capable ? "hybrid" : "mai",
        },
      });
      expect(await voiceStart(paths, o)).toStrictEqual({
        embedder: "off",
        identity: capable ? "running" : "restarted",
        server: "restarted",
      });
      expect(kept).toStrictEqual(
        capable ? ["voice-server"] : ["voice-server", "voice-identity"]
      );
      const plist = readFileSync(plistOf("voice-server", "", []).path, "utf8");
      expect(
        [
          "sk-or-secret-test",
          ...Object.values(readVoiceSecrets()).map(String),
        ].some((v) => plist.includes(v))
      ).toBe(false);
      kept.length = 0;
      stopped.length = 0;
      setSettings({
        voice: {
          speakers: true,
          speechModelsConsent: true,
          transcriber: "local",
        },
      });
      await voiceStart(paths, o);
      expect(kept).toContain("voice-server");
      expect(capable || stopped.includes("voice-identity")).toBe(true);
      kept.length = 0;
      await voiceStart(paths, o);
      expect(kept).toStrictEqual([]);
      // Interrupted between the atomic rotation and launchd reconciliation.
      const before = readVoiceSecrets();
      writeFileSync(
        VOICE_SECRETS,
        JSON.stringify({ ...before, voiceProxyToken: "rotated" })
      );
      expect((await voiceStart(paths, o)).server).toBe("restarted");
      expect(kept).toStrictEqual(["voice-server"]);
      kept.length = 0;
      expect((await voiceStart(paths, o)).server).toBe("running");
      expect(kept).toStrictEqual([]);
      await voiceStart(paths, { ...o, loaded: () => Promise.resolve(false) });
      expect(kept).toStrictEqual(
        capable ? ["voice-server", "voice-identity"] : ["voice-server"]
      );
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
      Bun.env.OPENROUTER_API_KEY = prevKey;
      setSettings({ voice: null });
      rmSync(VOICE_SECRETS, { force: true });
      rmSync(support, { force: true, recursive: true });
    }
  }
);

it("voice-quiet-retired: an upgrade stops the retired helper's job, also when it is the only one, and removes only its own files", async (): Promise<void> => {
  const folder = mkdtempSync(join(tmpdir(), "voice-retired-"));
  const { path } = plistOf("voice-quiet", "", []);
  const stopped: string[] = [];
  const stop = (job: string) => {
    stopped.push(job);
    rmSync(plistOf(job, "", []).path, { force: true });
    return Promise.resolve();
  };
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "made-up");
    mkdirSync(join(folder, "codex-runtime"));
    mkdirSync(join(folder, "codex"));
    for (const name of [
      "outbox.json",
      "claude-usage.json",
      "secrets.json",
      "codex-runtime/bin",
      "codex/auth.json",
    ]) {
      writeFileSync(join(folder, name), "{}");
    }
    // A job launchd won't let go never stops voice from starting; its files wait for the next start.
    await removeRetiredVoiceJob(
      () => Promise.reject(new Error("still listed")),
      folder
    );
    expect(existsSync(join(folder, "outbox.json"))).toBe(true);
    await removeRetiredVoiceJob(stop, folder);
    expect(stopped).toStrictEqual(["voice-quiet"]);
    expect(readdirSync(folder).toSorted()).toStrictEqual([
      "codex",
      "secrets.json",
    ]);
    expect(readdirSync(join(folder, "codex"))).toStrictEqual(["auth.json"]);
    // Gone: the next start asks launchd nothing.
    await removeRetiredVoiceJob(stop, folder);
    expect(stopped).toStrictEqual(["voice-quiet"]);
  } finally {
    rmSync(path, { force: true });
    rmSync(folder, { force: true, recursive: true });
  }
});

it("a new Life build changes every job's arguments", (): void => {
  const launch = { args: [], binary: "/app/Helpers/life", env: {} };
  expect(jobArgsOf("server", launch, "b1")).not.toStrictEqual(
    jobArgsOf("server", launch, "b2")
  );
  expect(jobArgsOf("server", launch, "b1")).toStrictEqual(
    jobArgsOf("server", launch, "b1")
  );
});

it("voice run can replace itself with its child", (): void => {
  expect(typeof process.execve).toBe("function");
});

it("only his own Life's helper reads voice's secrets: a checkout or a second Life puts no token in its pair link and reads with VOICE_TOKEN", async (): Promise<void> => {
  const seen: string[] = [];
  const server = Bun.serve({
    fetch: (req) => {
      seen.push(req.headers.get("authorization") ?? "");
      return Response.json({});
    },
    port: 0,
  });
  const { voice } = settings();
  const token = process.env.VOICE_TOKEN;
  setSettings({ voice: { ...voice, url: server.url.origin } });
  process.env.VOICE_TOKEN = "env-token";
  mkdirSync(dirname(VOICE_SECRETS), { recursive: true });
  writeFileSync(
    VOICE_SECRETS,
    JSON.stringify({ voiceProxyToken: "device", lifeToken: "life" }),
    { mode: 0o600 }
  );
  try {
    // A test's data is a second Life.
    await call("/status/live");
    const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      // A checkout's `bun life`, his own data or not.
      await call("/status/live");
      // voiceProxyToken alone never authenticates Life (voice-life-token-scope).
      writeFileSync(
        VOICE_SECRETS,
        JSON.stringify({ voiceProxyToken: "device" }),
        {
          mode: 0o600,
        }
      );
      delete process.env.VOICE_TOKEN;
      const missingErr = await call("/status/live").catch(
        (error: unknown) => error
      );
      expect(missingErr).toBeInstanceOf(VoiceServerConfigError);
      expect(missingErr).toMatchObject({
        message: VOICE_SERVER_NOT_READY,
        missing: "token",
      });
      expect(thrownErrorOf(thrownErrorOf(missingErr).cause).message).toContain(
        "lifeToken"
      );
      process.env.VOICE_TOKEN = "env-token";
      chmodSync(VOICE_SECRETS, 0o640);
      const permsErr = await call("/status/live").catch(
        (error: unknown) => error
      );
      expect(permsErr).toBeInstanceOf(VoiceServerConfigError);
      expect(permsErr).toMatchObject({
        message: VOICE_SERVER_SECRETS_UNREADABLE,
        missing: "secrets",
      });
      expect(thrownErrorOf(thrownErrorOf(permsErr).cause).message).toContain(
        "readable by others"
      );
    } finally {
      own.mockRestore();
    }
    expect(seen).toStrictEqual(["Bearer env-token", "Bearer life"]);
    expect(pairLinkOf("https://life.example", "ABC234")).toBe(
      "life://pair?code=ABC234&life=https%3A%2F%2Flife.example"
    );
    const qr = new URL(
      pairLinkOf("https://life.example", "ABC234", undefined, "p".repeat(43))
    );
    expect(qr.searchParams.get("phoneProof")).toBe("p".repeat(43));
    expect(qr.searchParams.get("code")).toBe("ABC234");
    expect(qr.searchParams.has("token")).toBe(false);
    expect(qr.searchParams.has("url")).toBe(false);
    expect(
      pairLinkOf("http://127.0.0.1:46200", "ABC234", {
        mac: "ab12",
        relay: "https://relay.example./",
      })
    ).toEndWith("&mac=ab12&relay=https%3A%2F%2Frelay.example.%2F");
  } finally {
    rmSync(VOICE_SECRETS, { force: true });
    setSettings({ voice: voice ?? null });
    if (token === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = token;
    }
    void server.stop(true);
  }
});

it("export and import say how they ended, never raw JSON", (): void => {
  const done = recordingsLineOf(
    "export",
    0,
    'copying audio\n{"ok":true,"files":12,"bytes":2048}\n'
  );
  expect(done).toStrictEqual({ line: "Exported 12 files.", ok: true });
  expect(
    recordingsLineOf(
      "import",
      1,
      '{"ok":false,"error":"this install isn\'t empty"}'
    ).line
  ).toBe("The import failed: this install isn't empty");
  expect(
    recordingsLineOf(
      "export",
      1,
      '{"ok":false,"occupied":true,"error":"not empty"}'
    )
  ).toStrictEqual({
    line: "The export failed: not empty",
    occupied: true,
    ok: false,
  });
  expect(recordingsLineOf("import", 2, '{"unexpected":1}').line).toBe(
    "The import failed: it stopped with status 2"
  );
  expect(recordingsLineOf("export", 1, "error: no space left").line).toEndWith(
    "no space left"
  );
});

it("the status line: what keeps voice from running first, then the wanted children that aren't", (): void => {
  const up = { state: "running", why: null };
  const all = (
    c: Partial<Record<string, { state: string | null; why: string | null }>>
  ) => ({
    embedder: up,
    identity: up,
    quiet: up,
    server: up,
    ...c,
  });
  expect(voiceLineOf(all({}), true)).toBe("Running");
  expect(
    voiceLineOf(all({ server: { state: null, why: "Add your key" } }), false)
  ).toBe("Add your key");
  expect(
    voiceLineOf(all({ identity: { state: null, why: "off" } }), true)
  ).toBe("Running");
  expect(
    voiceLineOf(all({ embedder: { state: "waiting", why: null } }), true)
  ).toBe("Running; not running: embedder");
  expect(voiceLineOf(all({}), false)).toBe("Not answering");
});

it("voice-health-transient-timeout: one timed-out /health probe retries and succeeds; persistent failures return false", async (): Promise<void> => {
  const sleeps: number[] = [];
  const sleep = (ms: number) => {
    sleeps.push(ms);
    return Promise.resolve();
  };

  // Single transient timeout on attempt 1 -> sleeps once, retries with a fresh AbortSignal, succeeds on attempt 2.
  const seen: { signal: AbortSignal | null | undefined; url: string }[] = [];
  let attempt = 0;
  const recovered = await isVoiceAnswering("http://127.0.0.1:47613", {
    fetchHealth: (url, init) => {
      attempt += 1;
      seen.push({ signal: init.signal, url });
      return attempt === 1
        ? Promise.reject(new DOMException("timed out", "TimeoutError"))
        : Promise.resolve(Response.json({ ok: true }));
    },
    sleep,
  });
  expect(recovered).toBe(true);
  expect(seen.map((s) => s.url)).toStrictEqual([
    "http://127.0.0.1:47613/health",
    "http://127.0.0.1:47613/health",
  ]);
  expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
  expect(seen[1]?.signal).toBeInstanceOf(AbortSignal);
  expect(seen[0]?.signal).not.toBe(seen[1]?.signal);
  expect(sleeps).toStrictEqual([250]);

  // Healthy on the first try: does not sleep or make a second request.
  sleeps.length = 0;
  let healthyHits = 0;
  expect(
    await isVoiceAnswering("http://127.0.0.1:47613", {
      fetchHealth: () => {
        healthyHits += 1;
        return Promise.resolve(Response.json({ ok: true }));
      },
      sleep,
    })
  ).toBe(true);
  expect(healthyHits).toBe(1);
  expect(sleeps).toStrictEqual([]);

  // Persistent non-OK response returns false after exhausting retries.
  let failingHits = 0;
  expect(
    await isVoiceAnswering("http://127.0.0.1:47613", {
      fetchHealth: () => {
        failingHits += 1;
        return Promise.resolve(new Response("down", { status: 503 }));
      },
      sleep,
    })
  ).toBe(false);
  expect(failingHits).toBe(2);
  expect(sleeps).toStrictEqual([250]);

  // Persistent connection failure returns false after exhausting retries.
  sleeps.length = 0;
  let refusedHits = 0;
  expect(
    await isVoiceAnswering("http://127.0.0.1:47613", {
      fetchHealth: () => {
        refusedHits += 1;
        return Promise.reject(new Error("ECONNREFUSED"));
      },
      sleep,
    })
  ).toBe(false);
  expect(refusedHits).toBe(2);
  expect(sleeps).toStrictEqual([250]);
});

it("a server.env others can read is the status line, never a status stuck on Checking", async (): Promise<void> => {
  const support = mkdtempSync(join(tmpdir(), "voice-status-"));
  const serverEnv = join(support, "server.env");
  writeFileSync(serverEnv, "A=1\n", { mode: 0o644 });
  chmodSync(serverEnv, 0o644);
  try {
    const status = await voiceStatus({ ...at, serverEnv, support });
    expect(Object.keys(status)).toStrictEqual(["line"]);
    expect(status.line).toContain("readable by others");
  } finally {
    rmSync(support, { force: true, recursive: true });
  }
});

describe("voiceStatus non-own isolation", (): void => {
  it("voice-status-non-own-no-live-probe: non-own Life never probes live loopback voice or launchd", async (): Promise<void> => {
    const support = await mkdtemp(join(tmpdir(), "voice-non-own-"));
    const fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("non-own voiceStatus must not probe loopback /health")
    );
    const jobSpy = spyOn(
      hostPlatform.launchd,
      "readJobState"
    ).mockRejectedValue(
      new Error("non-own voiceStatus must not probe launchd")
    );
    try {
      const status = await voiceStatus(
        { ...at, serverEnv: join(support, "server.env"), support },
        false
      );
      expect([
        fetchSpy.mock.calls.length,
        jobSpy.mock.calls.length,
        "answering" in status && status.answering,
      ]).toStrictEqual([0, 0, false]);
    } finally {
      jobSpy.mockRestore();
      fetchSpy.mockRestore();
      await rm(support, { force: true, recursive: true });
    }
  });
});

it("RESTIC_BINARY uses the platform-aware packaged path and voice server fingerprint tracks backup and cloud scope changes", async (): Promise<void> => {
  const macEnv = serverEnvOf(inputs({ backup, backups: true, capable: true }));
  const win = (o: Partial<VoiceInputs> = {}) =>
    inputs({
      openRouterKey: "sk-or-win",
      transcriber: "mai",
      windows: true,
      ...o,
    });
  const winEnv = serverEnvOf(win({ backup, backups: true }));
  expect([
    macEnv.RESTIC_BINARY,
    winEnv.RESTIC_BINARY,
    winEnv.RESTIC_REPOSITORY,
  ]).toStrictEqual([
    join(at.helpers, "restic"),
    join(at.helpers, "tools", "bin", "restic.exe"),
    backup.repository,
  ]);
  const fp = (o: Partial<VoiceInputs> = {}) =>
    readVoiceFingerprint("server", at, () => Promise.resolve(win(o)));
  expect(await fp({ secrets: { voiceProxyToken: "rotated" } })).not.toBe(
    await fp({ secrets: { voiceProxyToken: "previous" } })
  );
  const [withoutBackup, withBackup, withOtherRepo, revokedWin] =
    await Promise.all([
      fp(),
      fp({ backup, backups: true }),
      fp({
        backup: { ...backup, repository: "/cloud/Other/restic" },
        backups: true,
      }),
      fp({ transcriber: "local" }),
    ]);
  expect(withoutBackup).toBeDefined();
  expect(withBackup).toBeDefined();
  expect(withBackup).not.toBe(withoutBackup);
  expect(withOtherRepo).not.toBe(withBackup);
  expect(revokedWin).toBeDefined();
  expect(revokedWin).not.toBe(withoutBackup);
});

it("installed voice preparation mints once, skips worktrees, and logs a mint failure", async (): Promise<void> => {
  let calls = 0;
  const prepare = () => {
    calls += 1;
    return {};
  };
  prepareVoiceSecrets(prepare, true);
  expect(calls).toBe(1);
  prepareVoiceSecrets(prepare, false);
  expect(calls).toBe(1);
  // voice-mint-failure-logged: a failed mint leaves a line, never a silent voice outage.
  prepareVoiceSecrets(() => {
    throw new Error("made-up mint failure");
  }, true);
  expect(
    (await recentEvents(1, "run.error")).filter(
      (e) => e.step === "voice.secrets" && e.error === "made-up mint failure"
    )
  ).toHaveLength(1);
});

it("voiceRun server creates the voice support and audio folders before spawning when voiceStart never ran", async (): Promise<void> => {
  const base = mkdtempSync(join(tmpdir(), "life-voice-run-"));
  const freshAt: VoicePaths = {
    helpers: "/app/Helpers",
    resources: "/app/Resources",
    serverEnv: join(base, "voice", "server.env"),
    support: join(base, "voice"),
  };
  let audioExistedAtLaunch = false;
  const runSpy = spyOn(hostPlatform, "runChild").mockImplementation(() => {
    audioExistedAtLaunch = existsSync(join(freshAt.support, "audio"));
    return Promise.resolve(0);
  });
  try {
    expect(existsSync(freshAt.support)).toBe(false);
    const result = await voiceRun("server", freshAt, () =>
      Promise.resolve(inputs({ at: freshAt, windows: true }))
    );
    expect(result).toStrictEqual({ code: 0, state: "exited" });
    expect(audioExistedAtLaunch).toBe(true);
    expect(existsSync(freshAt.support)).toBe(true);
    expect(existsSync(join(freshAt.support, "audio"))).toBe(true);
  } finally {
    runSpy.mockRestore();
    rmSync(base, { force: true, recursive: true });
  }
});

it("supervisor hosts report Running when healthy without launchd states and map Windows supervisor logs", async (): Promise<void> => {
  const supervisorChildren = {
    embedder: { state: null, why: null },
    identity: { state: null, why: null },
    server: { state: null, why: null },
  };
  expect(voiceLineOf(supervisorChildren, true, "supervisor")).toBe("Running");
  expect(voiceLineOf(supervisorChildren, false, "supervisor")).toBe(
    "Not answering"
  );
  expect(
    voiceLineOf(
      { ...supervisorChildren, server: { state: null, why: "Missing key" } },
      true,
      "supervisor"
    )
  ).toBe("Missing key");
  expect(voiceLineOf(supervisorChildren, true, "launchd")).toBe(
    "Running; not running: embedder, identity, server"
  );

  const support = await mkdtemp(join(tmpdir(), "voice-win-status-"));
  const winPlatform = hostPlatformFor(true);
  try {
    const status = await voiceStatus(
      { ...at, serverEnv: join(support, "server.env"), support },
      false,
      winPlatform
    );
    const logs = "logs" in status ? status.logs : {};
    expect(logs.embedder).toMatch(/life-voice-run-embedder\.log$/u);
    expect(logs.identity).toMatch(/life-voice-run-identity\.log$/u);
    expect(logs.server).toMatch(/life-voice-run-server\.log$/u);
    expect(JSON.stringify(logs)).not.toContain("com.ericedouard.life.");
  } finally {
    await rm(support, { force: true, recursive: true });
  }
});
