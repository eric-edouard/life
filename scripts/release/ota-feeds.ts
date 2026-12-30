// The newest build and one earlier build per distinct host requirement, newest first.
// Each directory travels with the publication, including on rollback.
import { existsSync, readFileSync } from "node:fs";
import { link, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { hostReaderOf, type HostReader } from "./ota-host";
import type { HostCompatibility, OtaHostConfig, PageBuild } from "./ota-types";

interface Feed {
  dir: string;
  latest: PageBuild;
}

const olderDir = (root: string, index: number): string =>
  join(root, `older-${index}`);

const isBuild = (value: unknown): value is PageBuild =>
  typeof value === "object" &&
  value !== null &&
  "build" in value &&
  typeof value.build === "string" &&
  /^[0-9.]+$/u.test(value.build) &&
  "commit" in value &&
  typeof value.commit === "string" &&
  (!("requiredHostCommit" in value) ||
    typeof value.requiredHostCommit === "string");

function* feeds(root: string): Generator<Feed> {
  for (let index = 0; ; index++) {
    const dir = index === 0 ? root : olderDir(root, index);
    const file = join(dir, "build.json");
    if (!existsSync(file)) {
      return;
    }
    const latest: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isBuild(latest)) throw new Error("Invalid OTA build");
    yield { dir, latest };
  }
}

export const retainPhoneBuilds = async (
  root: string,
  staged: string,
  prefix: string,
  requirement: string,
  readHost: HostReader
): Promise<void> => {
  const seen = new Set([requirement]);
  for (const { dir, latest } of feeds(root)) {
    const required = latest.requiredHostCommit;
    if (required === undefined || required === "" || seen.has(required)) {
      continue;
    }
    const dest = olderDir(staged, seen.size);
    await mkdir(dest);
    for (const name of [
      "build.json",
      "manifest.plist",
      `${prefix}-${latest.build}.ipa`,
    ]) {
      await link(join(dir, name), join(dest, name));
    }
    seen.add(required);
    if ((await readHost(required))?.state === "compatible") {
      break;
    }
  }
};

interface Offer {
  dir: string;
  host?: HostCompatibility;
  latest: PageBuild | null;
}

export const readPhoneOffer = async (
  root: string,
  readHost: HostReader,
  probe = false,
  requested?: string | null
): Promise<Offer> => {
  let newest: Offer | undefined;
  let compatible: Offer | undefined;
  try {
    for (const feed of feeds(root)) {
      const host = await readHost(feed.latest.requiredHostCommit);
      const offer = { ...feed, host };
      if (probe) return offer;
      if (!host || host.state === "compatible") {
        // iOS may already have the manifest when the computer catches up.
        if (
          requested === undefined ||
          requested === null ||
          requested === feed.latest.build
        )
          return offer;
        compatible ??= offer;
      }
      newest ??= offer;
    }
  } catch {
    // A publisher may be replacing the directory. Never assume compatibility.
  }
  return compatible ?? newest ?? { dir: root, latest: null };
};

/** Release status and crash monitoring follow the same build as the install page. */
export const readInstalledPhoneOffer = async (
  otaDir: string
): Promise<Offer> => {
  const config = Bun.file(join(otaDir, "config.json"));
  const value: unknown = (await config.exists())
    ? await config.json()
    : undefined;
  const raw =
    value !== null && typeof value === "object" && "host" in value
      ? value.host
      : undefined;
  const host: OtaHostConfig | undefined =
    raw !== null &&
    typeof raw === "object" &&
    "repoDir" in raw &&
    typeof raw.repoDir === "string" &&
    "infoPlistPath" in raw &&
    typeof raw.infoPlistPath === "string"
      ? {
          repoDir: raw.repoDir,
          infoPlistPath: raw.infoPlistPath,
          ...("swappedPath" in raw && typeof raw.swappedPath === "string"
            ? { swappedPath: raw.swappedPath }
            : {}),
        }
      : undefined;
  return readPhoneOffer(join(otaDir, "public"), hostReaderOf(host));
};
