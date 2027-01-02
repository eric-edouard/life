import { expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as platform from "../core/platform";
import { SECRETS } from "../core/secret";
import { setSettings, settings } from "../core/settings";
import { voiceServer } from "../test-data/store-fixtures";
import {
  call,
  readOwnerOnly,
  readVoiceServerConfig,
  readVoiceServerProblem,
  VOICE_SERVER_NOT_READY,
  VOICE_SERVER_SECRETS_UNREADABLE,
  VOICE_SERVER_URL_BLANK,
  VOICE_SERVER_WRITES,
  VoiceServerConfigError,
  voiceServerMissing,
  writeVoiceServer,
} from "./voice-server-call";

test("a file others can read is refused on the Mac and read on Windows, whose mode bits are not permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-secrets-"));
  const file = join(dir, "secrets.json");
  try {
    writeFileSync(file, "{}");
    chmodSync(file, 0o666);
    expect(() => readOwnerOnly(file, false)).toThrow("readable by others");
    expect(readOwnerOnly(file, true)).toBe("{}");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Voice 3 (architecture audit, 9 Dec 2026): a write passed as a read skipped the log and the measured copy's refusal.
test("every write to the voice server is one of its contract's routes, and a write outside the list or passed as a read is refused before it is sent (case voice-writes-one-door)", async () => {
  const contract = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../voice-server/openapi.json"),
      "utf8"
    )
  ) as { paths: Record<string, Record<string, unknown>> };
  for (const write of VOICE_SERVER_WRITES) {
    const [method = "", path = ""] = write.split(" ");
    expect(contract.paths[path]?.[method.toLowerCase()], write).toBeDefined();
  }
  const fetched = spyOn(globalThis, "fetch");
  try {
    await expect(call("/notifications", { body: {} })).rejects.toThrow(
      "not a read"
    );
    await expect(call("/not-a-read")).rejects.toThrow("VOICE_SERVER_READS");
    await expect(call("/search/extra", { body: {} })).rejects.toThrow(
      "VOICE_SERVER_READS"
    );
    await expect(
      writeVoiceServer({ method: "DELETE", path: "/people/x" })
    ).rejects.toThrow("not in VOICE_SERVER_WRITES");
    expect(fetched).not.toHaveBeenCalled();
  } finally {
    fetched.mockRestore();
  }
});

test("voice reads bypass local proxies and reject redirects with their status", async () => {
  const server = voiceServer({});
  const sent = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 307 })
  );
  try {
    await expect(
      call("/search", { body: { text: "synthetic" } })
    ).rejects.toMatchObject({ status: 307 });
    expect(sent.mock.calls[0]?.[1]).toMatchObject({
      proxy: false,
      redirect: "manual",
    });
  } finally {
    sent.mockRestore();
    server.close();
  }
});

test("missing voice-server token gives plain recovery copy with operator cause, never misdiagnosing live HTTP failures", async () => {
  const prevToken = process.env.VOICE_TOKEN;
  delete process.env.VOICE_TOKEN;
  try {
    expect(voiceServerMissing()).toBe(VOICE_SERVER_NOT_READY);
    expect(readVoiceServerProblem()?.retry).toBe("voice");
    expect(voiceServerMissing()).not.toContain("lifeToken");
    expect(voiceServerMissing()).not.toContain("VOICE_TOKEN");
    let caught: unknown;
    try {
      readVoiceServerConfig();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VoiceServerConfigError);
    expect((caught as VoiceServerConfigError).missing).toBe("token");
    expect((caught as Error).message).toBe(VOICE_SERVER_NOT_READY);
    expect(((caught as Error).cause as Error).message).toContain("lifeToken");
  } finally {
    if (prevToken !== undefined) {
      process.env.VOICE_TOKEN = prevToken;
    }
  }
  const server = voiceServer({});
  const failed = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 500 })
  );
  try {
    const err = await call("/status/live").catch((error: unknown) => error);
    expect(err).not.toBeInstanceOf(VoiceServerConfigError);
    expect((err as Error).message).toBe("voice server GET /status/live: 500");
  } finally {
    failed.mockRestore();
    server.close();
  }
});

test("blank voice.url and unreadable secrets file stay distinct from auto-mintable missing token and never leak internals", () => {
  const prevVoice = settings().voice;
  const prevToken = process.env.VOICE_TOKEN;
  const prevSecrets = existsSync(SECRETS.voiceSecrets)
    ? readFileSync(SECRETS.voiceSecrets)
    : undefined;
  try {
    setSettings({ voice: { ...prevVoice, url: "   " } });
    expect(voiceServerMissing()).toBe(VOICE_SERVER_URL_BLANK);
    expect(voiceServerMissing()).not.toBe(VOICE_SERVER_NOT_READY);
    expect(voiceServerMissing()).not.toContain("voice.url");
    expect(readVoiceServerProblem()?.retry).toBe("none");
    let urlErr: unknown;
    try {
      readVoiceServerConfig();
    } catch (error) {
      urlErr = error;
    }
    expect(urlErr).toBeInstanceOf(VoiceServerConfigError);
    expect((urlErr as VoiceServerConfigError).missing).toBe("url");
    expect((urlErr as Error).message).toBe(VOICE_SERVER_URL_BLANK);
    expect(((urlErr as Error).cause as Error).message).toContain("voice.url");

    setSettings({ voice: prevVoice ?? null });
    delete process.env.VOICE_TOKEN;
    mkdirSync(dirname(SECRETS.voiceSecrets), { recursive: true });
    writeFileSync(SECRETS.voiceSecrets, "{invalid-json", { mode: 0o600 });
    const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
    try {
      let parseErr: unknown;
      try {
        readVoiceServerConfig();
      } catch (error) {
        parseErr = error;
      }
      expect(parseErr).toBeInstanceOf(VoiceServerConfigError);
      expect((parseErr as Error).cause).toBeInstanceOf(SyntaxError);
      expect((parseErr as Error).message).toBe(VOICE_SERVER_SECRETS_UNREADABLE);
      expect(voiceServerMissing()).toBe(VOICE_SERVER_SECRETS_UNREADABLE);
      expect(readVoiceServerProblem()?.retry).toBe("none");
      expect(voiceServerMissing()).not.toContain(SECRETS.voiceSecrets);
      expect(voiceServerMissing()).not.toContain("JSON");

      if (!platform.WINDOWS) {
        writeFileSync(
          SECRETS.voiceSecrets,
          JSON.stringify({ lifeToken: "life" }),
          { mode: 0o600 }
        );
        chmodSync(SECRETS.voiceSecrets, 0o640);
        let permsErr: unknown;
        try {
          readVoiceServerConfig();
        } catch (error) {
          permsErr = error;
        }
        expect(permsErr).toBeInstanceOf(VoiceServerConfigError);
        expect((permsErr as Error).message).not.toContain("chmod");
        expect(((permsErr as Error).cause as Error).message).toContain(
          "readable by others"
        );
        expect(voiceServerMissing()).toBe(VOICE_SERVER_SECRETS_UNREADABLE);
        expect(readVoiceServerProblem()?.retry).toBe("none");
        expect(voiceServerMissing()).not.toContain(SECRETS.voiceSecrets);
        expect(voiceServerMissing()).not.toContain("chmod");
      }
    } finally {
      own.mockRestore();
    }
  } finally {
    setSettings({ voice: prevVoice ?? null });
    if (prevToken === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = prevToken;
    }
    if (prevSecrets === undefined) {
      rmSync(SECRETS.voiceSecrets, { force: true });
    } else {
      writeFileSync(SECRETS.voiceSecrets, prevSecrets, { mode: 0o600 });
      if (!platform.WINDOWS) {
        chmodSync(SECRETS.voiceSecrets, 0o600);
      }
    }
  }
});
