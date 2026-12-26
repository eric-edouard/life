import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { sha256Hasher } from "../../core/hash";
import { hostPlatform } from "../platform/host-platform";
import { runSatelliteLoop } from "../watcher/satellite-runner";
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

// Pre-init CLI for `bun life satellite <pair|run|status|enable|disable|unpair|install-agent>`.
// Runs BEFORE primary host initialization so a parked MacBook never loads primary secrets, plugins, or Voice.

const LAUNCH_AGENT_LABEL = "com.ericedouard.life.satellite";
const REDIRECT_URI = "http://127.0.0.1/satellite/callback";
const out = (s: string) => {
  process.stdout.write(`${s}\n`);
};
const err = (s: string) => {
  process.stderr.write(`${s}\n`);
};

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
  out(
    `Installed ${plistPath} (load with: launchctl bootstrap gui/$(id -u) ${plistPath})`
  );
  return 0;
}

export async function runSatelliteCli(
  args: readonly string[],
  root = SATELLITE_ROOT
): Promise<number> {
  const [sub = "", ...rest] = args;
  switch (sub) {
    case "pair": {
      const [origin, code, proof] = rest;
      if (
        origin === undefined ||
        origin === "" ||
        code === undefined ||
        code === "" ||
        proof === undefined ||
        proof === ""
      ) {
        err("Usage: bun life satellite pair <origin> <code> <proof>");
        return 2;
      }
      return await pairSatellite(origin, code, proof, root);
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
            origin: cfg?.origin ?? null,
            paired: tok !== undefined,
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
        return 0;
      }
      if (target === "photos") {
        writeSatelliteConfig(
          { ...cfg, collectors: { ...cfg.collectors, photos: on } },
          root
        );
        return 0;
      }
      err(`Usage: bun life satellite ${sub} <screen-words|photos>`);
      return 2;
    }
    case "unpair": {
      purgeSatelliteAuthAndSpool(root);
      out("Satellite unpaired and local spool purged.");
      return 0;
    }
    case "install-agent":
      return installLaunchAgent(rest[0]);
    default:
      err(
        "Usage: bun life satellite <pair|run|status|enable|disable|unpair|install-agent>"
      );
      return 2;
  }
}
