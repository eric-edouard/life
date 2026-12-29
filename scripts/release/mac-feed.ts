import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { DAY, HOUR, MIN } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";
import { requestHostUpdate } from "@life/server/src/host/updates/host-update-status";
import { isNewerVersion } from "@life/server/src/host/windows/update";
import { z } from "zod";

import { withScratchDir } from "../shared/script-cli";
import { checkUpdate, readInfo, unpack } from "./check-mac-update";
import { embedAppcastReleaseNotes } from "./embed-release-notes";
import { VOICE_SUPPORT_DIR } from "./ota-signing";

// The owner's own Mac is offered each promoted version without a public release (his ruling of 29 Dec 2026). One step per
// call, from release-main.sh's computer lane: ask release.yml for production's newest promoted version, signed and
// notarized for the Mac alone and published nowhere; once built, check it and put it in the feed that Mac reads
// (`ota-server.ts`, /mac/ on his tailnet). Life then offers it like any update, and his tap installs it.
//   bun scripts/release/mac-feed.ts
// Set up once: the feed folder with its first appcast.xml, and the app's own `SUFeedURL` default (docs/releasing.md).
// Prints OFFERED <version> when the feed changed; exits 3 when that version could not be built or was refused.

const OTA_DIR = join(VOICE_SUPPORT_DIR, "ota");
const FEED_DIR = join(OTA_DIR, "mac");
const INSTALLED = "/Applications/Life.app";
const UPDATE_DIR = join(
  homedir(),
  "Library/Application Support/Life/state/host-update"
);
const GIVE_UP = 3;
/** One build at a time, and this many for one version before an agent looks at it. */
const MAX_BUILDS = 3;
/** GitHub lists a run some seconds after it was asked for. */
const LISTED_WITHIN = 10 * MIN;
/** GitHub keeps the build for a day: near its end, it is built again. */
const KEPT = DAY - HOUR;
const MAX_CHANGES = 40;

const SigningRuns = z.array(
  z.object({
    conclusion: z.string(),
    createdAt: z.string(),
    databaseId: z.number(),
    displayTitle: z.string(),
    headSha: z.string(),
    status: z.string(),
  })
);
export type SigningRun = z.infer<typeof SigningRuns>[number];
const Asked = z.object({ at: z.number(), version: z.string() });

/** This version can't be offered as it is. Any other error is a try that didn't get through, and goes again. */
class Refused extends Error {}

const print = (line: string) => process.stdout.write(`${line}\n`);

export interface FeedFacts {
  /** When a build of `version` was last asked for (ms), 0 for never. */
  askedAt: number;
  commit: string;
  /** The version the feed offers now. */
  offered: string;
  installed: string;
  now: number;
  /** The newest public release. */
  published: string;
  runs: SigningRun[];
  /** Production's own promoted version, undefined until its tag exists. */
  version: string | undefined;
}

export type FeedStep =
  | { do: "ask" | "give-up" | "nothing" | "public" | "wait" }
  | { do: "take"; run: number };

/** `release.yml`'s run-name for these builds; a run's commit says which version it is, the app then confirms it. */
export const SIGNING_TITLE = "Sign production for the Mac";

/** The newest promoted version (`x.y.z`, z above 0) among a commit's tags: `x.y.0` is a public release's own. */
export const promotedVersionOf = (tags: string[]): string | undefined =>
  tags
    .flatMap((tag) => /^v(\d+\.\d+\.[1-9]\d*)$/u.exec(tag)?.[1] ?? [])
    .sort((a, b) => Bun.semver.order(b, a))[0];

/** What this call does. Only the newest version counts: one overtaken before its build is never offered. */
export const feedStepOf = (facts: FeedFacts): FeedStep => {
  const { installed, offered, published, version } = facts;
  if (version === undefined || !isNewerVersion(version, published)) {
    return {
      do: isNewerVersion(published, offered) ? "public" : "nothing",
    };
  }
  if (
    !(isNewerVersion(version, offered) && isNewerVersion(version, installed))
  ) {
    return { do: "nothing" };
  }
  const runs = facts.runs
    .filter(
      (run) =>
        run.displayTitle === SIGNING_TITLE && run.headSha === facts.commit
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  if (runs.some((run) => run.status !== "completed")) {
    return { do: "wait" };
  }
  const built = runs.find(
    (run) =>
      run.conclusion === "success" &&
      facts.now - Date.parse(run.createdAt) < KEPT
  );
  if (built) {
    return { do: "take", run: built.databaseId };
  }
  if (runs.filter((run) => run.conclusion !== "success").length >= MAX_BUILDS) {
    return { do: "give-up" };
  }
  return { do: facts.now - facts.askedAt < LISTED_WITHIN ? "wait" : "ask" };
};

/** CI's own signed entry, downloaded from `origin` instead: the archive's signature stays as CI made it. */
export const feedEntryOf = (
  appcast: string,
  entry: { changes: string[]; origin: string; shape: string; version: string }
) => {
  const zip = `Life-${entry.version}.zip`;
  const url = new RegExp(`\\burl="[^"]*/${zip.replaceAll(".", "\\.")}"`, "gu");
  if (appcast.match(url)?.length !== 1) {
    throw new Error(`appcast.xml does not list ${zip} once`);
  }
  return embedAppcastReleaseNotes(
    appcast.replace(url, () => `url="${entry.origin}/mac/${zip}"`),
    entry.version,
    entry.changes.length === 0
      ? "Fixes and improvements."
      : entry.changes.map((change) => `- ${change}`).join("\n"),
    entry.shape
  );
};

const offeredVersionOf = (appcast: string) =>
  /<sparkle:version>(\d+\.\d+\.\d+)<\/sparkle:version>/u.exec(appcast)?.[1] ??
  "0.0.0";

const run = (cmd: string[]) => execOk(cmd, { timeout: 15 * MIN });
const lines = (text: string) => text.split("\n").filter((line) => line !== "");

/** The archive first, then the feed that names it, each in one rename: a reader never sees half of either. */
export const publish = async (dir: string, appcast: string, zip?: string) => {
  await mkdir(dir, { recursive: true });
  const kept = new Set(["appcast.xml", "asked.json"]);
  if (zip !== undefined) {
    const name = zip.split("/").at(-1) ?? zip;
    await copyFile(zip, join(dir, `${name}.part`));
    await rename(join(dir, `${name}.part`), join(dir, name));
    kept.add(name);
  }
  await writeFile(join(dir, "appcast.xml.part"), appcast);
  await rename(join(dir, "appcast.xml.part"), join(dir, "appcast.xml"));
  await Promise.all(
    (await readdir(dir))
      .filter((name) => !kept.has(name))
      .map((name) => rm(join(dir, name), { force: true }))
  );
};

const readAskedAt = async (version: string | undefined) => {
  const file = Bun.file(join(FEED_DIR, "asked.json"));
  if (!(await file.exists())) {
    return 0;
  }
  const asked = Asked.parse(await file.json());
  return asked.version === version ? asked.at : 0;
};

const readFacts = async (): Promise<FeedFacts> => {
  const commit = (
    await run(["git", "rev-parse", "refs/remotes/origin/production"])
  ).trim();
  const version = promotedVersionOf(
    lines(await run(["git", "tag", "--points-at", commit]))
  );
  const [published, runs, feed, installed, askedAt] = await Promise.all([
    run(["gh", "release", "view", "--json", "tagName", "--jq", ".tagName"]),
    run([
      ...["gh", "run", "list", "--workflow", "release.yml", "--limit", "50"],
      ...["--event", "workflow_dispatch", "--json"],
      "conclusion,createdAt,databaseId,displayTitle,headSha,status",
    ]),
    readFile(join(FEED_DIR, "appcast.xml"), "utf-8"),
    readInfo(INSTALLED, "CFBundleVersion"),
    readAskedAt(version),
  ]);
  return {
    askedAt,
    commit,
    installed,
    now: Date.now(),
    offered: offeredVersionOf(feed),
    published: published.trim().replace(/^v/u, ""),
    runs: SigningRuns.parse(JSON.parse(runs)),
    version,
  };
};

/** What came since the installed version: commit subjects, public already. */
const readChanges = async (installed: string, commit: string) =>
  lines(
    await run([
      ...["git", "log", "--first-parent", `--max-count=${MAX_CHANGES}`],
      ...["--format=%s", `v${installed}..${commit}`],
    ])
  );

/** CI's app and its feed entry, or a refusal: the right version, signed as the installed app, whole and newer. */
const checkedAppOf = async (dir: string, version: string) => {
  const zip = join(dir, `Life-${version}.zip`);
  const appcast = join(dir, "updates", "appcast.xml");
  try {
    const app = await unpack(zip, join(dir, "app"));
    const built = await readInfo(app, "CFBundleVersion");
    if (built !== version) {
      throw new Error(`the build of ${version} says it is ${built}`);
    }
    await checkUpdate(app, zip, appcast, INSTALLED);
    return { app, appcast: await readFile(appcast, "utf-8"), zip };
  } catch (error) {
    throw new Refused(error instanceof Error ? error.message : String(error));
  }
};

const take = async (
  facts: FeedFacts & { version: string },
  id: number,
  origin: string
) => {
  await withScratchDir("life-mac-feed-", async (dir) => {
    await run([
      ...["gh", "run", "download", String(id)],
      ...["--name", "mac-release", "--dir", dir],
    ]);
    const { app, appcast, zip } = await checkedAppOf(dir, facts.version);
    const shape = await readFile(
      join(app, "Contents", "Resources", "rollback-shape.txt"),
      "utf-8"
    );
    await publish(
      FEED_DIR,
      feedEntryOf(appcast, {
        changes: await readChanges(facts.installed, facts.commit),
        origin,
        shape: shape.trim(),
        version: facts.version,
      }),
      zip
    );
  });
};

const ask = async (version: string) => {
  // Kept before the call: a request that timed out may still have started one.
  await writeFile(
    join(FEED_DIR, "asked.json"),
    JSON.stringify({ at: Date.now(), version })
  );
  await run([
    ...["gh", "workflow", "run", "release.yml", "--ref", "production"],
    ...["-f", `version=${version}`, "-f", "mac_only=true"],
  ]);
  print(`asked for ${version}`);
};

const offer = (version: string) => {
  // Life looks once an hour by itself: this asks it to look now, as the phone's own button does.
  requestHostUpdate(UPDATE_DIR, undefined, true);
  print(`OFFERED ${version}`);
};

const tick = async (origin: string) => {
  const facts = await readFacts();
  const step = feedStepOf(facts);
  const { version } = facts;
  if (step.do === "public") {
    await publish(
      FEED_DIR,
      await run([
        ...["gh", "release", "download", `v${facts.published}`],
        ...["--pattern", "appcast.xml", "--output", "-"],
      ])
    );
    offer(facts.published);
  } else if (step.do === "ask" && version !== undefined) {
    await ask(version);
  } else if (step.do === "take" && version !== undefined) {
    await take({ ...facts, version }, step.run, origin);
    offer(version);
  } else if (step.do === "give-up") {
    throw new Refused(`${version} failed to build ${MAX_BUILDS} times`);
  }
};

if (import.meta.main) {
  if (existsSync(join(FEED_DIR, "appcast.xml"))) {
    const { origin } = z
      .object({ origin: z.url({ protocol: /^https$/u }) })
      .parse(await Bun.file(join(OTA_DIR, "config.json")).json());
    try {
      await tick(origin);
    } catch (error) {
      if (!(error instanceof Refused)) {
        throw error;
      }
      print(error.message);
      process.exit(GIVE_UP);
    }
  }
}
