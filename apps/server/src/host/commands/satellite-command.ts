import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { sha256Hasher } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { hostPlatform } from "../platform/host-platform";
import {
  runSatelliteLoop,
  sendSatelliteHeartbeat,
  sendSatelliteUnpair,
} from "../watcher/satellite-runner";
import {
  purgeSatelliteAuthAndSpool,
  purgeScreenSpool,
  readSatelliteConfig,
  readSatelliteToken,
  readScreenSpool,
  readSyncedPhotoHashes,
  SATELLITE_ROOT,
  satellitePaths,
  writeSatelliteConfig,
  writeSatelliteToken,
} from "../watcher/satellite-store";

const RegisterResponse = z.object({ client_id: z.string().min(1) });
const TokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1),
});

// Pre-init CLI for `bun life satellite <pair-url|run|status|enable|disable|pause|resume|unpair|install-agent>`.
// Runs BEFORE primary host initialization so a parked MacBook never loads primary secrets, plugins, or Voice.

const LAUNCH_AGENT_LABEL = "com.ericedouard.life.satellite";
const REDIRECT_URI = "http://127.0.0.1/satellite/callback";
const out = (s: string) => {
  process.stdout.write(`${s}\n`);
};
const err = (s: string) => {
  process.stderr.write(`${s}\n`);
};

/** Strictly parses a paste-only pairing link (`https://<host>/satellite-pair#code=<code>&proof=<proof>`). */
export function parseSatellitePairLink(
  raw: string
): { code: string; origin: string; proof: string } | { error: string } {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { error: "Invalid pairing link format" };
  }
  if (url.protocol !== "https:") {
    return { error: "Pairing link must use https://" };
  }
  if (url.pathname !== "/satellite-pair" || url.search !== "") {
    return { error: "Unexpected pairing link path or query" };
  }
  const params = new URLSearchParams(url.hash.replace(/^#/u, ""));
  const allowedKeys = new Set(["code", "proof"]);
  for (const key of params.keys()) {
    if (!allowedKeys.has(key)) {
      return { error: "Unexpected parameter in pairing link" };
    }
  }
  const code = params.get("code")?.trim() ?? "";
  const proof = params.get("proof")?.trim() ?? "";
  if (code === "" || proof === "") {
    return { error: "Pairing link is missing required credentials" };
  }
  return { code, origin: url.origin, proof };
}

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
  root = SATELLITE_ROOT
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
  writeSatelliteConfig(
    {
      collectors: existing?.collectors ?? { photos: true, screenWords: true },
      origin: base,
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
  out(`Paired satellite with ${base} (root: ${root})`);
  return 0;
}

function installLaunchAgent(binaryPath?: string): number {
  if (hostPlatform.keepsVoice !== "launchd") {
    err("install-agent requires macOS launchd");
    return 2;
  }
  const appContents = "/Applications/Life.app/Contents";
  const lifeHelperBin = join(appContents, "Helpers", "life");
  const bin =
    binaryPath ??
    (existsSync(lifeHelperBin) ? lifeHelperBin : process.execPath);
  const paths = satellitePaths();
  mkdirSync(paths.logDir, { mode: 0o700, recursive: true });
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
${envBlock}  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${join(paths.logDir, "launchd.out.log")}</string>
  <key>StandardErrorPath</key><string>${join(paths.logDir, "launchd.err.log")}</string>
</dict>
</plist>
`;
  writeFileSync(plistPath, xml, "utf8");
  const domain = launchctlDomain();
  if (domain !== undefined) {
    runLaunchctl(["bootout", `${domain}/${LAUNCH_AGENT_LABEL}`]);
    const bootCode = runLaunchctl(["bootstrap", domain, plistPath]);
    if (bootCode !== 0) {
      err(
        `Wrote ${plistPath}, but launchctl bootstrap failed (exit ${bootCode}). Retry with: launchctl bootstrap ${domain} ${plistPath}`
      );
      return 1;
    }
  }
  out(`Installed and bootstrapped ${plistPath}`);
  return 0;
}

function uninstallLaunchAgent(): void {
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
      if (rest.length > 0) {
        err(
          "Usage: pipe pairing link via stdin to `bun life satellite pair-url` (never pass secrets as arguments)"
        );
        return 2;
      }
      const raw = await (io.readStdin ?? readStdinText)();
      const parsed = parseSatellitePairLink(raw);
      if ("error" in parsed) {
        err(parsed.error);
        return 2;
      }
      const code = await pairSatellite(
        parsed.origin,
        parsed.code,
        parsed.proof,
        root
      );
      if (
        code === 0 &&
        hostPlatform.keepsVoice === "launchd" &&
        root === SATELLITE_ROOT
      ) {
        return installLaunchAgent();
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
      await runSatelliteLoop(ac.signal, { root });
      return 0;
    }
    case "status": {
      const cfg = readSatelliteConfig(root);
      const tok = readSatelliteToken(root);
      out(
        JSON.stringify(
          {
            collectors: cfg?.collectors ?? null,
            name: hostname().replace(/\.local$/iu, ""),
            origin: cfg?.origin ?? null,
            paired: tok !== undefined,
            paused: cfg?.paused === true,
            root,
            screenSpoolCount: readScreenSpool(root).length,
            syncedPhotosCount: readSyncedPhotoHashes(root).size,
            tokenStatus: tok?.status ?? null,
          },
          null,
          2
        )
      );
      return 0;
    }
    case "pause":
    case "resume": {
      const cfg = readSatelliteConfig(root);
      if (!cfg) {
        err("Satellite is not paired yet.");
        return 1;
      }
      writeSatelliteConfig({ ...cfg, paused: sub === "pause" }, root);
      await sendSatelliteHeartbeat("awake", { root }).catch(
        (error: unknown) => {
          log("run.error", {
            ...errorOf(error),
            step: "satellite.heartbeat",
          });
        }
      );
      out(sub === "pause" ? "Satellite paused." : "Satellite resumed.");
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
      if (target === "screen-words") {
        writeSatelliteConfig(
          { ...cfg, collectors: { ...cfg.collectors, screenWords: on } },
          root
        );
        if (!on) {
          purgeScreenSpool(root);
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
        writeSatelliteConfig(
          { ...cfg, collectors: { ...cfg.collectors, photos: on } },
          root
        );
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
      err(`Usage: bun life satellite ${sub} <screen-words|photos>`);
      return 2;
    }
    case "unpair": {
      const remoteRevoked = await sendSatelliteUnpair({ root }).catch(
        () => false
      );
      if (root === SATELLITE_ROOT) {
        uninstallLaunchAgent();
      }
      purgeSatelliteAuthAndSpool(root);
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
      return installLaunchAgent(rest[0]);
    default:
      err(
        "Usage: bun life satellite <pair-url|run|status|enable|disable|pause|resume|unpair|install-agent>"
      );
      return 2;
  }
}
