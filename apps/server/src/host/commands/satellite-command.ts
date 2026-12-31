import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { sha256Hasher } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LOGS } from "../../core/platform";
import {
  detectFriendlyComputerName,
  parseSatellitePairKey,
} from "../connector/satellite-pair-key";
import { hostPlatform } from "../platform/host-platform";
import { runSatelliteFiles } from "../watcher/satellite-files";
import {
  countAcknowledgedPhotos,
  detectSatelliteMissingPermissions,
  pushSatelliteCollect,
  runSatelliteLoop,
  satelliteHostVersion,
  satelliteUpdateTo,
  sendSatelliteHeartbeat,
  sendSatelliteUnpair,
} from "../watcher/satellite-runner";
import type { PendingCollect } from "../watcher/satellite-store";
import {
  changeFilesSwitch,
  purgeScreenSpool,
  readFilesAccess,
  readSatelliteConfig,
  readSatelliteToken,
  readScreenSpool,
  SATELLITE_ROOT,
  satellitePaths,
  unpairSatelliteLocal,
  writeHelperUpdateState,
  writeSatelliteConfig,
  writeSatelliteToken,
} from "../watcher/satellite-store";

const RegisterResponse = z.object({ client_id: z.string().min(1) });
export { parseSatellitePairKey as parseSatellitePairLink } from "../connector/satellite-pair-key";
const TokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1),
});

// Pre-init CLI for `bun life satellite <pair-url|run|status|enable|disable|pause|resume|unpair|install-agent|update-state>`.
// Runs BEFORE primary host initialization so a parked MacBook never loads primary secrets, plugins, or Voice.

const LAUNCH_AGENT_LABEL = "com.ericedouard.life.satellite";
const REDIRECT_URI = "http://127.0.0.1/satellite/callback";
const out = (s: string) => {
  process.stdout.write(`${s}\n`);
};
const err = (s: string) => {
  process.stderr.write(`${s}\n`);
};

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    if (Buffer.concat(chunks).length > 8192) {
      break;
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

function launchctlDomain(): string | undefined {
  const uid = process.getuid?.();
  return uid === undefined ? undefined : `gui/${uid}`;
}

function runLaunchctl(args: string[]): number {
  try {
    const proc = Bun.spawnSync(["launchctl", ...args], {
      stderr: "ignore",
      stdout: "ignore",
    });
    return proc.exitCode ?? 1;
  } catch {
    return 1;
  }
}

async function pairSatellite(
  origin: string,
  code: string,
  satelliteProof: string,
  root = SATELLITE_ROOT,
  opts: {
    files?: boolean;
    hostName?: string;
    photos?: boolean;
    screenWords?: boolean;
  } = {}
): Promise<number> {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    err("Satellite pairing requires a valid https:// origin");
    return 2;
  }
  if (parsedOrigin.protocol !== "https:") {
    err("Satellite pairing requires HTTPS (plain http:// is refused)");
    return 2;
  }
  const base = parsedOrigin.origin;
  const regRes = await fetch(`${base}/auth/oauth2/register`, {
    body: JSON.stringify({
      client_name: "Life Satellite",
      redirect_uris: [REDIRECT_URI],
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!regRes.ok) {
    err(`Satellite register failed (${regRes.status})`);
    return 1;
  }
  const regParsed = RegisterResponse.safeParse(
    await regRes.json().catch(() => null)
  );
  if (!regParsed.success) {
    err("Satellite register returned an invalid response");
    return 1;
  }
  const reg = regParsed.data;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = sha256Hasher().update(verifier).digest("base64url");
  const resource = `${base}/mcp`;
  const authForm = new FormData();
  authForm.set("client_id", reg.client_id);
  authForm.set("code_challenge", challenge);
  authForm.set("code_challenge_method", "S256");
  authForm.set("pairing", code);
  authForm.set("redirect_uri", REDIRECT_URI);
  authForm.set("resource", resource);
  authForm.set("response_type", "code");
  authForm.set("satelliteProof", satelliteProof);

  const authRes = await fetch(`${base}/auth/oauth2/authorize`, {
    body: authForm,
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const location = authRes.headers.get("location");
  if (
    authRes.status !== 302 ||
    location === null ||
    !location.startsWith(`${REDIRECT_URI}?`)
  ) {
    err("Satellite authorization refused: check pairing code and proof");
    return 1;
  }
  const authCode = new URL(location).searchParams.get("code");
  if (authCode === null || authCode === "") {
    err("Satellite authorization returned no code");
    return 1;
  }
  const tokBody = new URLSearchParams({
    client_id: reg.client_id,
    code: authCode,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: REDIRECT_URI,
    resource,
  });
  const tokRes = await fetch(`${base}/auth/oauth2/token`, {
    body: tokBody,
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!tokRes.ok) {
    err(`Satellite token exchange failed (${tokRes.status})`);
    return 1;
  }
  const tokParsed = TokenResponse.safeParse(
    await tokRes.json().catch(() => null)
  );
  if (!tokParsed.success) {
    err("Satellite token exchange returned an invalid response");
    return 1;
  }
  const tok = tokParsed.data;
  const existing = readSatelliteConfig(root);
  const collectors = {
    photos: opts.photos ?? existing?.collectors.photos ?? true,
    screenWords: opts.screenWords ?? existing?.collectors.screenWords ?? true,
  };
  writeSatelliteConfig(
    {
      collectors,
      ...(opts.hostName !== undefined && { hostName: opts.hostName }),
      origin: base,
      paused: false,
      ...(existing?.photosFrom !== undefined && existing.photosFrom !== ""
        ? { photosFrom: existing.photosFrom }
        : {}),
    },
    root
  );
  writeSatelliteToken(
    {
      accessToken: tok.access_token,
      clientId: reg.client_id,
      expiresAt: clock().getTime() + tok.expires_in * 1000,
      origin: base,
      refreshToken: tok.refresh_token,
      status: "ok",
    },
    root
  );
  changeFilesSwitch({ on: opts.files === true, paused: false }, root);
  const pushed = await pushSatelliteCollect(
    {
      paused: false,
      photos: collectors.photos,
      screenWords: collectors.screenWords,
    },
    { root }
  ).catch(() => "transient" as const);
  if (pushed !== "ok") {
    const after = readSatelliteConfig(root);
    if (after) {
      writeSatelliteConfig(
        {
          ...after,
          pendingCollect: {
            paused: false,
            photos: collectors.photos,
            screenWords: collectors.screenWords,
          },
        },
        root
      );
    }
  }
  await sendSatelliteHeartbeat("awake", { root }).catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "satellite.heartbeat" });
  });
  out(`Paired satellite with ${base} (root: ${root})`);
  return 0;
}

async function installLaunchAgent(binaryPath?: string): Promise<number> {
  if (hostPlatform.keepsVoice !== "launchd") {
    err("install-agent requires macOS launchd");
    return 2;
  }
  const appContents = "/Applications/Life.app/Contents";
  const lifeHelperBin = join(appContents, "Helpers", "life");
  const bin =
    binaryPath ??
    (existsSync(lifeHelperBin) ? lifeHelperBin : process.execPath);
  hostPlatform.launchd.refuseJobChange();
  const paths = satellitePaths();
  mkdirSync(paths.logDir, { mode: 0o700, recursive: true });
  mkdirSync(LOGS, { recursive: true });
  // Both paths below: launchd starts nothing while Life's encrypted folder is locked, and writes nothing into it.
  const plistDir = join(homedir(), "Library", "LaunchAgents");
  mkdirSync(plistDir, { recursive: true });
  const plistPath = join(plistDir, `${LAUNCH_AGENT_LABEL}.plist`);
  const envBlock = existsSync(lifeHelperBin)
    ? `  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>app.life.mac</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>LIFE_CODE_DIR</key><string>${join(appContents, "Resources", "life")}</string>
    <key>LIFE_EVENTKIT</key><string>${join(appContents, "Helpers", "life-eventkit")}</string>
    <key>LIFE_LLAMA_SERVER</key><string>${join(appContents, "Helpers", "llama", "llama-server")}</string>
  </dict>\n`
    : "";
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bin}</string>
    <string>satellite</string>
    <string>run</string>
  </array>
${envBlock}  <key>WorkingDirectory</key><string>${paths.root}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${join(LOGS, `${LAUNCH_AGENT_LABEL}.log`)}</string>
  <key>StandardErrorPath</key><string>${join(LOGS, `${LAUNCH_AGENT_LABEL}.log`)}</string>
</dict>
</plist>
`;
  writeFileSync(plistPath, xml, "utf8");
  try {
    await hostPlatform.launchd.reloadJob(LAUNCH_AGENT_LABEL, plistPath);
  } catch (error) {
    err(
      `Wrote ${plistPath}, but launchd did not start it (${error instanceof Error ? error.message : String(error)}). Run install-agent again.`
    );
    return 1;
  }
  out(`Installed and bootstrapped ${plistPath}`);
  return 0;
}

function clearAcknowledgedCollect(
  root: string,
  expectedOrigin: string,
  acked: PendingCollect
): void {
  const after = readSatelliteConfig(root);
  if (!after || after.origin !== expectedOrigin || !after.pendingCollect) {
    return;
  }
  const remaining: PendingCollect = { ...after.pendingCollect };
  if (acked.paused !== undefined && remaining.paused === acked.paused) {
    delete remaining.paused;
  }
  if (acked.photos !== undefined && remaining.photos === acked.photos) {
    delete remaining.photos;
  }
  if (
    acked.screenWords !== undefined &&
    remaining.screenWords === acked.screenWords
  ) {
    delete remaining.screenWords;
  }
  const { pendingCollect: _pc, ...base } = after;
  writeSatelliteConfig(
    Object.keys(remaining).length > 0
      ? { ...base, pendingCollect: remaining }
      : base,
    root
  );
}

function uninstallLaunchAgent(): void {
  hostPlatform.launchd.refuseJobChange();
  const plistPath = join(
    homedir(),
    "Library",
    "LaunchAgents",
    `${LAUNCH_AGENT_LABEL}.plist`
  );
  const domain = launchctlDomain();
  if (domain !== undefined) {
    runLaunchctl(["bootout", `${domain}/${LAUNCH_AGENT_LABEL}`]);
  }
  rmSync(plistPath, { force: true });
}

export async function runSatelliteCli(
  args: readonly string[],
  root = SATELLITE_ROOT,
  io: { readStdin?: () => Promise<string> } = {}
): Promise<number> {
  const [sub = "", ...rest] = args;
  switch (sub) {
    case "pair": {
      err(
        "Passing pairing secrets on the command line is disabled. Pipe the pairing link to: bun life satellite pair-url"
      );
      return 2;
    }
    case "pair-url": {
      const allowedFlags = new Set(["--files", "--no-photos", "--no-screen"]);
      if (rest.some((arg) => !allowedFlags.has(arg))) {
        err(
          "Usage: pipe pairing key via stdin to `bun life satellite pair-url [--files] [--no-photos] [--no-screen]` (never pass secrets as arguments)"
        );
        return 2;
      }
      const raw = await (io.readStdin ?? readStdinText)();
      const parsed = parseSatellitePairKey(raw);
      if ("error" in parsed) {
        err(parsed.error);
        return 2;
      }
      if (root === SATELLITE_ROOT) {
        // Before the one-time code is used: the helper's job could not be installed after.
        hostPlatform.launchd.refuseJobChange();
      }
      const code = await pairSatellite(
        parsed.origin,
        parsed.code,
        parsed.proof,
        root,
        {
          ...(parsed.name !== undefined && { hostName: parsed.name }),
          files: rest.includes("--files"),
          photos: !rest.includes("--no-photos"),
          screenWords: !rest.includes("--no-screen"),
        }
      );
      if (
        code === 0 &&
        hostPlatform.keepsVoice === "launchd" &&
        root === SATELLITE_ROOT
      ) {
        return await installLaunchAgent();
      }
      return code;
    }
    case "heartbeat": {
      const state = rest[0] === "sleeping" ? "sleeping" : "awake";
      const res = await sendSatelliteHeartbeat(state, { root });
      return res === "ok" ? 0 : 1;
    }
    case "run": {
      const ac = new AbortController();
      process.on("SIGINT", () => ac.abort());
      process.on("SIGTERM", () => ac.abort());
      const files = runSatelliteFiles(ac.signal, { root });
      // It ends by itself when the pairing is over; the files loop ends with it.
      await runSatelliteLoop(ac.signal, { root }).finally(() => ac.abort());
      await files;
      return 0;
    }
    case "status": {
      const cfg = readSatelliteConfig(root);
      const tok = readSatelliteToken(root);
      const hasConfig = existsSync(satellitePaths(root).config);
      const name = await detectFriendlyComputerName();
      const files = readFilesAccess(root).on;
      const missingPermissions = cfg
        ? await detectSatelliteMissingPermissions({ ...cfg.collectors, files })
        : [];
      out(
        JSON.stringify(
          {
            collectors: cfg?.collectors ?? null,
            files,
            hostName: cfg?.hostName ?? null,
            hostVersion: satelliteHostVersion(root) ?? null,
            missingPermissions,
            name,
            origin: cfg?.origin ?? null,
            paired: tok !== undefined || hasConfig,
            paused: cfg?.paused === true,
            photosTotal: cfg?.photosTotal ?? null,
            root,
            screenSpoolCount: readScreenSpool(root).length,
            syncedPhotosCount: countAcknowledgedPhotos(
              root,
              cfg?.photosSinceIso
            ),
            tokenStatus: tok?.status ?? (hasConfig ? "reauth_required" : null),
            updateTo: satelliteUpdateTo({ root }) ?? null,
          },
          null,
          2
        )
      );
      return 0;
    }
    case "update-state": {
      // Life.app says how its update to the host's version goes; the heartbeat carries it to the host.
      const parsed = z
        .enum(["available", "needsClick", "updating"])
        .safeParse(rest[0]);
      const clientId = readSatelliteToken(root)?.clientId;
      const target = satelliteUpdateTo({ root });
      // Only about the version it tried: a late report never marks the next one.
      if (
        !parsed.success ||
        clientId === undefined ||
        target === undefined ||
        rest[1] !== target
      ) {
        err(
          "Usage: life satellite update-state <available|needsClick|updating> <version>, while that update is due"
        );
        return 2;
      }
      writeHelperUpdateState(
        { at: clock().toISOString(), clientId, state: parsed.data, target },
        root
      );
      return (await sendSatelliteHeartbeat("awake", { root })) === "ok" ? 0 : 1;
    }
    case "pause":
    case "resume": {
      const cfg = readSatelliteConfig(root);
      if (!cfg) {
        err("Satellite is not paired yet.");
        return 1;
      }
      const paused = sub === "pause";
      changeFilesSwitch({ paused }, root);
      const nextPending = { ...cfg.pendingCollect, paused };
      writeSatelliteConfig(
        { ...cfg, paused, pendingCollect: nextPending },
        root
      );
      const pushed = await pushSatelliteCollect({ paused }, { root }).catch(
        () => "transient" as const
      );
      if (pushed === "ok") {
        clearAcknowledgedCollect(root, cfg.origin, { paused });
      }
      await sendSatelliteHeartbeat("awake", { root }).catch(
        (error: unknown) => {
          log("run.error", {
            ...errorOf(error),
            step: "satellite.heartbeat",
          });
        }
      );
      out(paused ? "Satellite paused." : "Satellite resumed.");
      return 0;
    }
    case "enable":
    case "disable": {
      const target = rest[0];
      const cfg = readSatelliteConfig(root);
      if (!cfg) {
        err("Satellite is not paired yet.");
        return 1;
      }
      const on = sub === "enable";
      if (target === "files") {
        changeFilesSwitch({ on, paused: cfg.paused === true }, root);
        await sendSatelliteHeartbeat("awake", { root });
        return 0;
      }
      if (target === "screen-words") {
        const nextPending = { ...cfg.pendingCollect, screenWords: on };
        writeSatelliteConfig(
          {
            ...cfg,
            collectors: { ...cfg.collectors, screenWords: on },
            pendingCollect: nextPending,
            ...(!on && { remoteScreenEnabled: false }),
          },
          root
        );
        if (!on) {
          purgeScreenSpool(root);
        }
        const pushed = await pushSatelliteCollect(
          { screenWords: on },
          { root }
        ).catch(() => "transient" as const);
        if (pushed === "ok") {
          clearAcknowledgedCollect(root, cfg.origin, { screenWords: on });
        }
        await sendSatelliteHeartbeat("awake", { root }).catch(
          (error: unknown) => {
            log("run.error", {
              ...errorOf(error),
              step: "satellite.heartbeat",
            });
          }
        );
        return 0;
      }
      if (target === "photos") {
        const nextPending = { ...cfg.pendingCollect, photos: on };
        writeSatelliteConfig(
          {
            ...cfg,
            collectors: { ...cfg.collectors, photos: on },
            pendingCollect: nextPending,
          },
          root
        );
        const pushed = await pushSatelliteCollect(
          { photos: on },
          { root }
        ).catch(() => "transient" as const);
        if (pushed === "ok") {
          clearAcknowledgedCollect(root, cfg.origin, { photos: on });
        }
        await sendSatelliteHeartbeat("awake", { root }).catch(
          (error: unknown) => {
            log("run.error", {
              ...errorOf(error),
              step: "satellite.heartbeat",
            });
          }
        );
        return 0;
      }
      err(`Usage: bun life satellite ${sub} <screen-words|photos|files>`);
      return 2;
    }
    case "unpair": {
      if (root === SATELLITE_ROOT) {
        // Before the other computer hears of it: a refusal later would leave this one half unpaired.
        hostPlatform.launchd.refuseJobChange();
      }
      const remoteRevoked = await sendSatelliteUnpair({ root }).catch(
        () => false
      );
      if (root === SATELLITE_ROOT) {
        uninstallLaunchAgent();
      }
      unpairSatelliteLocal(root);
      out(
        JSON.stringify({
          localPurged: true,
          note: remoteRevoked
            ? "Disconnected and revoked on your primary computer."
            : "Local credentials and queued captures were deleted, but your primary computer could not be reached. Disconnect this helper there when back online.",
          remoteRevoked,
        })
      );
      return 0;
    }
    case "install-agent":
      return await installLaunchAgent(rest[0]);
    default:
      err(
        "Usage: bun life satellite <pair-url|run|status|enable|disable|pause|resume|unpair|install-agent|update-state>"
      );
      return 2;
  }
}
