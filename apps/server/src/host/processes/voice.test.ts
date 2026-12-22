import { describe, expect, test as it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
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
import { CODEX_COMPONENT_ROOT } from "../../models/runtime-auth";
import {
  call,
  readVoiceSecrets,
} from "../../sources/voice-server/voice-server-call";
import { hostPlatform } from "../platform/host-platform";
import { plistOf } from "../platform/launchd-mac";
import type { VoiceInputs, VoicePaths } from "./voice";
import {
  embedderArgsOf,
  fromHelperOnly,
  identityEnvOf,
  isVoiceAnswering,
  jobArgsOf,
  mintVoiceSecrets,
  OWNER_KEYS,
  pairLinkOf,
  pairTokenOf,
  prepareVoiceSecrets,
  readVoiceServerFingerprint,
  recordingsEnvOf,
  serverEnvOf,
  setVoiceKey,
  startVoiceChildren,
  VOICE_LAUNCHES,
  voiceLineOf,
  voicePathsHere,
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
  codexRoot: "/app/codex-component",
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
      openRouterKey: "sk-or-made-up",
      publicUrl: "https://life.example/voice",
      secrets: {
        deviceToken: "phone-token",
        elevenLabsKey: "el-legacy",
        lifeToken: "life-token",
        macToken: "mac-token",
      },
      transcriber: "hybrid",
    })
  );
  expect(env.DATABASE_PATH).toBe("/tmp/voice/archive.sqlite");
  expect(env.AUDIO_DIR).toBe("/tmp/voice/audio");
  expect(env.LISTEN_HOST).toBe("127.0.0.1");
  expect(env.PUBLIC_BASE_URL).toBe("https://life.example/voice");
  expect(env.DEVICE_TOKEN_HASH).toBe(sha("phone-token"));
  expect(env.LIFE_TOKEN_HASH).toBe(sha("life-token"));
  expect(env.CORRECTIONS_TOKEN_HASH).toBeUndefined();
  expect(env.MAC_TOKEN_HASH).toBe(sha("mac-token"));
  expect(env.ELEVENLABS_API_KEY).toBeUndefined();
  expect(env.OPENROUTER_API_KEY).toBe("sk-or-made-up");
  expect(env.LIFE_CLOUD_SPEECH_SCOPE).toBe("hybrid");
  expect(Object.values(env).some((v) => v.includes("token"))).toBe(false);
});

describe("quiet managed VOICE_CODEX_ROOT", (): void => {
  it("quiet passes VOICE_CODEX_ROOT from managed CODEX_COMPONENT_ROOT and never passes legacy VOICE_CODEX", (): void => {
    expect(voicePathsHere().codexRoot).toBe(CODEX_COMPONENT_ROOT);
    const launch = VOICE_LAUNCHES.quiet(inputs({ at }));
    const env = typeof launch === "object" ? launch.env : undefined;
    expect(typeof launch).toBe("object");
    expect(env?.VOICE_CODEX_ROOT).toBe("/app/codex-component");
    expect(env?.VOICE_CODEX).toBeUndefined();
    expect(env?.VOICE_URL).toBeDefined();
  });

  it("quiet launches without VOICE_CODEX_ROOT when no managed Codex root is set so capture and Claude summaries keep running", (): void => {
    const launch = VOICE_LAUNCHES.quiet(
      inputs({ at: { ...at, codexRoot: "" } })
    );
    const env = typeof launch === "object" ? launch.env : undefined;
    expect(typeof launch).toBe("object");
    expect(env?.VOICE_CODEX_ROOT).toBeUndefined();
    expect(env?.VOICE_CODEX).toBeUndefined();
    expect(env?.VOICE_URL).toBeDefined();
  });
});

it("on Windows voice is the server alone: no Mac helper, no speaker recognition, no embedder", (): void => {
  const win = (o: Partial<VoiceInputs> = {}) =>
    inputs({
      openRouterKey: "sk-or-win",
      transcriber: "mai",
      windows: true,
      ...o,
    });
  const server = VOICE_LAUNCHES.server(win());
  const mac = VOICE_LAUNCHES.server(inputs({ capable: true }));
  expect([
    VOICE_LAUNCHES.quiet(win()),
    VOICE_LAUNCHES.identity(win()),
    VOICE_LAUNCHES.embedder(win()),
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
    VOICE_LAUNCHES.quiet(inputs()) !== undefined,
  ]).toStrictEqual([
    undefined,
    undefined,
    undefined,
    "string",
    "string",
    join(at.helpers, "life.exe"),
    [
      `--config=${join(at.resources, "voice-server", "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      join(at.resources, "voice-server", "index.js"),
    ],
    "1",
    "mai",
    join(at.helpers, "life"),
    [
      `--config=${join(at.resources, "voice-server", "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      join(at.resources, "voice-server", "index.js"),
    ],
    "1",
    undefined,
    true,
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
      quiet: "off",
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
});

it("minting fills only the missing secrets, keeps every key voice doesn't own, and writes an owner-only file once", (): void => {
  try {
    mkdirSync(dirname(VOICE_SECRETS), { recursive: true });
    writeFileSync(
      VOICE_SECRETS,
      JSON.stringify({ claudeToken: "claude", future: 1, macToken: "kept" }),
      { mode: 0o600 }
    );
    const secrets = mintVoiceSecrets();
    expect(secrets.macToken).toBe("kept");
    expect(secrets.claudeToken).toBe("claude");
    expect(secrets.future).toBe(1);
    for (const k of [
      "deviceToken",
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

it("the owner's server.env goes under voice's own", (): void => {
  const kind = "PRIVATE KEY";
  const fakeKey = `-----BEGIN ${kind}-----\nabc=\n-----END ${kind}-----`;
  const extra = parseEnv(`# the owner's extras
RESEND_API_KEY='re_123'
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
  expect(env.RESEND_API_KEY).toBe("re_123");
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
      inputs({ capable: true, secrets: minted, speakers: true })
    );
    const service = identityEnvOf("/s/identity", minted);
    expect(on.IDENTITY_URL).toBe("http://127.0.0.1:47614");
    expect(on.IDENTITY_URL).toBe(`http://${service.HOST}:${service.PORT}`);
    expect(on.IDENTITY_SECRET).toBe(minted.identitySecret);
    expect(service.IDENTITY_SECRET).toBe(minted.identitySecret);
    expect(service.UV_PROJECT_ENVIRONMENT).toBe("/s/identity/venv");
    expect(service.MODEL_DIR).toBe("/s/identity/model");
    expect(service.UV_PYTHON_PREFERENCE).toBe("only-managed");
  });

  it.each(["local", "hybrid"] as const)(
    "keeps Parakeet available in %s mode with speaker recognition off",
    (transcriber): void => {
      const input = inputs({
        capable: true,
        speakers: false,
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

it("start restarts a job only when its plist changed, stops one that can't run, and puts no secret in a plist", async (): Promise<void> => {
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
  const capable = hostPlatform.isCapableHere();
  try {
    rmSync(VOICE_SECRETS, { force: true });
    Bun.env.OPENROUTER_API_KEY = "sk-or-secret-test";
    setSettings({ voice: { speakers: false } });
    const withoutChoice = await voiceStart(paths, o);
    expect([withoutChoice.server, kept, stopped]).toStrictEqual(
      capable
        ? [
            "restarted",
            ["voice-server", "voice-quiet", "voice-identity"],
            ["voice-embedder"],
          ]
        : [
            expect.stringContaining("OpenRouter"),
            ["voice-quiet"],
            ["voice-server", "voice-identity", "voice-embedder"],
          ]
    );
    kept.length = 0;
    stopped.length = 0;
    setSettings({
      voice: { speakers: true, transcriber: capable ? "hybrid" : "mai" },
    });
    expect(await voiceStart(paths, o)).toStrictEqual({
      embedder: "off",
      identity: capable ? "running" : "off",
      quiet: "running",
      server: "restarted",
    });
    expect(kept).toStrictEqual(["voice-server"]);
    const plist = readFileSync(plistOf("voice-server", "", []).path, "utf8");
    expect(
      [
        "sk-or-secret-test",
        ...Object.values(readVoiceSecrets()).map(String),
      ].some((v) => plist.includes(v))
    ).toBe(false);
    kept.length = 0;
    stopped.length = 0;
    setSettings({ voice: { speakers: true, transcriber: "local" } });
    await voiceStart(paths, o);
    expect(capable ? kept : stopped).toContain("voice-server");
    kept.length = 0;
    await voiceStart(paths, o);
    expect(kept).toStrictEqual([]);
    setVoiceKey("claudeToken", "claude-token");
    await voiceStart(paths, o);
    expect([
      kept,
      readFileSync(plistOf("voice-quiet", "", []).path, "utf8").includes(
        "claude-token"
      ),
    ]).toStrictEqual([["voice-quiet"], false]);
    kept.length = 0;
    await voiceStart(paths, { ...o, loaded: () => Promise.resolve(false) });
    expect(kept).toStrictEqual(
      capable
        ? ["voice-server", "voice-quiet", "voice-identity"]
        : ["voice-quiet"]
    );
  } finally {
    Bun.env.OPENROUTER_API_KEY = prevKey;
    setSettings({ voice: null });
    rmSync(VOICE_SECRETS, { force: true });
    rmSync(support, { force: true, recursive: true });
  }
});

it("a new Life build changes every job's arguments", (): void => {
  const launch = { args: [], binary: "/app/Helpers/voice-quiet", env: {} };
  expect(jobArgsOf("quiet", launch, "b1")).not.toStrictEqual(
    jobArgsOf("quiet", launch, "b2")
  );
  expect(jobArgsOf("quiet", launch, "b1")).toStrictEqual(
    jobArgsOf("quiet", launch, "b1")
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
    JSON.stringify({ deviceToken: "device", lifeToken: "life" }),
    { mode: 0o600 }
  );
  try {
    // A test's data is a second Life.
    expect(pairTokenOf(true)).toBeUndefined();
    await call("/status/live");
    const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      // A checkout's `bun life`, his own data or not.
      expect(pairTokenOf()).toBeUndefined();
      expect(pairTokenOf(true)).toBe("device");
      await call("/status/live");
      // deviceToken alone never authenticates Life (voice-life-token-scope).
      writeFileSync(VOICE_SECRETS, JSON.stringify({ deviceToken: "device" }), {
        mode: 0o600,
      });
      delete process.env.VOICE_TOKEN;
      await expect(call("/status/live")).rejects.toThrow("lifeToken");
      process.env.VOICE_TOKEN = "env-token";
      chmodSync(VOICE_SECRETS, 0o640);
      await expect(call("/status/live")).rejects.toThrow("readable by others");
    } finally {
      own.mockRestore();
    }
    expect(seen).toStrictEqual(["Bearer env-token", "Bearer life"]);
    expect(pairLinkOf("https://life.example", "ABC234")).toBe(
      "life://pair?code=ABC234&life=https%3A%2F%2Flife.example"
    );
    const qr = new URL(
      pairLinkOf(
        "https://life.example",
        "ABC234",
        undefined,
        undefined,
        "p".repeat(43)
      )
    );
    expect(qr.searchParams.get("phoneProof")).toBe("p".repeat(43));
    expect(qr.searchParams.get("code")).toBe("ABC234");
    expect(pairLinkOf("https://life.example", "ABC234", "tok")).toContain(
      "token=tok&url=https%3A%2F%2Flife.example%2Fvoice"
    );
    expect(
      pairLinkOf("http://127.0.0.1:46200", "ABC234", undefined, {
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
    server.stop(true);
  }
});

it("OWNER_KEYS retires elevenLabsKey while preserving existing private keys in secrets.json", (): void => {
  expect(OWNER_KEYS).toStrictEqual(["claudeToken"]);
  try {
    rmSync(VOICE_SECRETS, { force: true });
    setVoiceKey("elevenLabsKey", "legacy-private-key");
    const stored = mintVoiceSecrets();
    setVoiceKey("claudeToken", " claude-key\n");
    const withClaude = readVoiceSecrets();
    setVoiceKey("claudeToken", "");
    expect([
      stored.elevenLabsKey,
      withClaude,
      readVoiceSecrets(),
      statSync(VOICE_SECRETS).mode.toString(8).endsWith("600"),
    ]).toStrictEqual([
      "legacy-private-key",
      { ...stored, claudeToken: "claude-key" },
      stored,
      true,
    ]);
  } finally {
    rmSync(VOICE_SECRETS, { force: true });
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
    expect(status).toStrictEqual({
      line: expect.stringContaining("readable by others"),
    });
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
    readVoiceServerFingerprint(at, () => Promise.resolve(win(o)));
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
  expect(revokedWin).toBeUndefined();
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

it("voice-jobs-replaced-by-a-test-run: only Life.app's helper changes voice's live jobs", async (): Promise<void> => {
  // 22 Dec 2026: a test run from a checkout rewrote the live jobs to run `bun voice`: 17 minutes with no voice server.
  const acted: string[] = [];
  const act = (job: string) => {
    acted.push(job);
    return Promise.resolve();
  };
  const refused = "voice's jobs change only from Life.app's helper";
  // Never the live defaults here: with the guard broken, they would stop the owner's voice server.
  await expect(fromHelperOnly(act)("voice-server")).rejects.toThrow(refused);
  await fromHelperOnly(act, true)("voice-server");
  expect(acted).toStrictEqual(["voice-server"]);
});
