import { existsSync } from "node:fs";
import {
  copyFile,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";

import { DAY, HOUR, MIN } from "@life/server/src/core/clock";
import { hostUpdateDirOf } from "@life/server/src/core/host-update-dir";
import { APP_FOLDERS } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";
import { requestHostUpdate } from "@life/server/src/host/updates/host-update-status";
import { isNewerVersion } from "@life/server/src/host/windows/update";
import { z } from "zod";

import { parseScriptArgs, withScratchDir } from "../shared/script-cli";
import type { Run } from "./check-mac-update";
import { checkUpdate, readInfo, unpack } from "./check-mac-update";
import { embedAppcastReleaseNotes } from "./embed-release-notes";
import { releaseOutputDir } from "./release-output";
import { appcastVersionOf } from "./release-platforms";

// The owner's own Mac is offered each promoted version without a public release (his ruling of 29 Dec 2026). One step per
// call, from release-main.sh's computer lane: ask release.yml for production's newest promoted version, signed and
// notarized for the Mac alone and published nowhere; once built, check it and put it in the feed that Mac reads
// (`ota-server.ts`, /mac/ on his tailnet). Life then offers it like any update, and his tap installs it.
//   bun scripts/release/mac-feed.ts <production's commit>
// Set up once: the feed folder with its first appcast.xml, and the app's own `SUFeedURL` default (docs/releasing.md).
// Prints OFFERED <version> when the feed changed; exits 3 when that version failed three times.

const INSTALLED = "/Applications/Life.app";
const UPDATE_DIR = hostUpdateDirOf(APP_FOLDERS.state);
const FAILED = 3;
/** One build at a time. This many failures of one version, to build or to pass its checks, and an agent looks at it. */
const MAX_FAILURES = 3;
/** A failure can be a passing one (GitHub, this Mac): the version is tried again, less often after the last. */
const RETRY_EVERY = 15 * MIN;
const RETRY_LATER = 6 * HOUR;
/** Life can hold an offer for a day and more before his tap: the archive it names stays that long. */
const ARCHIVE_KEPT = 7 * DAY;
/** GitHub lists a run some seconds after it was asked for. */
const LISTED_WITHIN = 10 * MIN;
/** GitHub keeps the build for a day: near its end, it is built again. */
const KEPT = DAY - HOUR;
const MAX_CHANGES = 40;
/** GitHub reruns one run 50 times at most: a new one is asked for after that. */
const MAX_ATTEMPTS = 50;

const SigningRuns = z.array(
  z.object({
    attempt: z.number(),
    conclusion: z.string(),
    /** Its latest attempt: a rerun keeps its first `createdAt`. */
    startedAt: z.string(),
    databaseId: z.number(),
    displayTitle: z.string(),
    headSha: z.string(),
    status: z.string(),
  })
);
export type SigningRun = z.infer<typeof SigningRuns>[number];
/** What this job remembers of the version it works on. */
const Tried = z.object({
  askedAt: z.number(),
  failedAt: z.number(),
  failures: z.number(),
  /** The newest overtaken version a try was started for: it and older ones get no other. */
  overtaken: z.string().optional(),
  version: z.string(),
});
export type Tried = z.infer<typeof Tried>;

const print = (line: string) => process.stdout.write(`${line}\n`);

/** A promoted version whose finished build GitHub still keeps. */
export interface BuiltVersion {
  commit: string;
  run: number;
  version: string;
}

export interface FeedFacts {
  /** Finished builds of versions promoted before production's newest. */
  built: BuiltVersion[];
  commit: string;
  /** The version the feed offers now. */
  offered: string;
  installed: string;
  now: number;
  /** The Mac app of the newest public release: older than that release when it changed nothing on the Mac. */
  published: string;
  runs: SigningRun[];
  /** Those that ended because GitHub had no Mac for them: nothing was built, nothing failed. */
  starved: number[];
  tried: Omit<Tried, "version">;
  /** Production's own promoted version, undefined until its tag exists. */
  version: string | undefined;
}

export type FeedStep =
  | { do: "ask" | "give-up" | "nothing" | "public" | "wait" }
  | { do: "rerun" | "take"; run: number }
  | ({ do: "take-overtaken" } & BuiltVersion);

/** `release.yml`'s run-name for these builds; a run's commit says which version it is, the app then confirms it. */
export const SIGNING_TITLE = "Sign production for the Mac";

/** This commit's builds, newest first. */
const buildsOf = (runs: SigningRun[], commit: string) =>
  runs
    .filter(
      (run) => run.displayTitle === SIGNING_TITLE && run.headSha === commit
    )
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

const Jobs = z.object({
  jobs: z.array(
    z.object({ conclusion: z.string(), steps: z.array(z.unknown()) })
  ),
});
/** GitHub cancels a job it finds no machine for before its first step. Any other unpassed job is a real failure. */
export const isStarved = (answer: string): boolean => {
  const unpassed = Jobs.parse(JSON.parse(answer)).jobs.filter(
    ({ conclusion }) => !["skipped", "success"].includes(conclusion)
  );
  return (
    unpassed.length > 0 &&
    unpassed.every(
      ({ conclusion, steps }) =>
        conclusion === "cancelled" && steps.length === 0
    )
  );
};

/** The newest promoted version (`x.y.z`, z above 0) among a commit's tags: `x.y.0` is a public release's own. */
export const promotedVersionOf = (tags: string[]): string | undefined =>
  tags
    .flatMap((tag) => /^v(\d+\.\d+\.[1-9]\d*)$/u.exec(tag)?.[1] ?? [])
    .sort((a, b) => Bun.semver.order(b, a))[0];

const isKept = (run: SigningRun, now: number) =>
  run.conclusion === "success" && now - Date.parse(run.startedAt) < KEPT;

/** Production's finished builds other than `commit`'s. `tagged`: each release tag's commit and name, one per line. */
export const builtVersionsOf = (
  runs: SigningRun[],
  tagged: string[],
  commit: string,
  now: number
): BuiltVersion[] =>
  runs.flatMap((run) => {
    if (
      run.displayTitle !== SIGNING_TITLE ||
      run.headSha === commit ||
      !isKept(run, now)
    ) {
      return [];
    }
    const version = promotedVersionOf(
      tagged.flatMap((line) => {
        const [sha, tag = ""] = line.split(" ");
        return sha === run.headSha ? [tag] : [];
      })
    );
    return version === undefined
      ? []
      : [{ commit: run.headSha, run: run.databaseId, version }];
  });

/** What the newest version needs now. */
const newestStepOf = (facts: FeedFacts): FeedStep => {
  const { installed, now, offered, published, starved, tried, version } = facts;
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
  const pause = tried.failures >= MAX_FAILURES ? RETRY_LATER : RETRY_EVERY;
  if (now - tried.failedAt < pause) {
    return { do: "wait" };
  }
  const runs = buildsOf(facts.runs, facts.commit);
  if (runs.some((run) => run.status !== "completed")) {
    return { do: "wait" };
  }
  const built = runs.find((run) => isKept(run, now));
  if (built) {
    return { do: "take", run: built.databaseId };
  }
  // The same run again: its next attempt also asks for the other kind of Mac (`release.yml`).
  const [newest] = runs;
  if (
    newest !== undefined &&
    starved.includes(newest.databaseId) &&
    newest.attempt < MAX_ATTEMPTS
  ) {
    return { do: "rerun", run: newest.databaseId };
  }
  // Builds that failed before the last time it gave up no longer count: it asks for new ones.
  const failed = runs.filter(
    (run) =>
      run.conclusion !== "success" &&
      !starved.includes(run.databaseId) &&
      Date.parse(run.startedAt) > tried.failedAt
  );
  if (failed.length >= MAX_FAILURES) {
    return { do: "give-up" };
  }
  return { do: now - tried.askedAt < LISTED_WITHIN ? "wait" : "ask" };
};

/**
 * What this call does. The newest version comes first; while it is waited for, the newest one already built is offered.
 * A build can take longer than the next promotion: waiting for the newest alone could offer nothing for days.
 */
export const feedStepOf = (facts: FeedFacts): FeedStep => {
  const step = newestStepOf(facts);
  if (step.do !== "wait") {
    return step;
  }
  const { built, installed, offered, published, tried } = facts;
  const [overtaken] = built
    .filter(({ version }) =>
      [installed, offered, published, tried.overtaken ?? "0.0.0"].every(
        (other) => isNewerVersion(version, other)
      )
    )
    .sort((a, b) => Bun.semver.order(b.version, a.version));
  return overtaken === undefined
    ? step
    : { do: "take-overtaken", ...overtaken };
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
  appcastVersionOf(appcast) ?? "0.0.0";

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

/** Where one feed lives and how it reaches the world: the owner's own, or a test's. */
export interface MacFeed {
  dir: string;
  installed: string;
  now: () => number;
  /** The tailnet server's https origin. */
  origin: string;
  run: Run;
  updateDir: string;
}

/**
 * The archive first, then the feeds that name it, each in one rename: a reader never sees half of either. The version's
 * own feed is what a helper Mac reads for the version its host runs, which can be older than the one offered now. What
 * was offered before stays for a while, for the tap still to come, and the host's own version for as long as it runs it.
 */
const publish = async (
  { dir, installed, now, run }: MacFeed,
  appcast: string,
  zip?: string
) => {
  if (zip !== undefined) {
    const name = basename(zip);
    await copyFile(zip, join(dir, `${name}.part`));
    await rename(join(dir, `${name}.part`), join(dir, name));
  }
  for (const name of [
    `appcast-${offeredVersionOf(appcast)}.xml`,
    "appcast.xml",
  ]) {
    await writeFile(join(dir, `${name}.part`), appcast);
    await rename(join(dir, `${name}.part`), join(dir, name));
  }
  const running = await readInfo(installed, "CFBundleVersion", run);
  const kept = [`Life-${running}.zip`, `appcast-${running}.xml`];
  for (const name of await readdir(dir)) {
    const file = join(dir, name);
    if (
      /^(?:Life-.*\.zip|appcast-.*\.xml)/u.test(name) &&
      !kept.includes(name) &&
      now() - (await stat(file)).mtimeMs > ARCHIVE_KEPT
    ) {
      await rm(file, { force: true });
    }
  }
};

const readTried = async ({ dir }: MacFeed, version: string | undefined) => {
  const file = Bun.file(join(dir, "tried.json"));
  const tried = (await file.exists())
    ? Tried.safeParse(await file.json()).data
    : undefined;
  return version !== undefined && tried?.version === version
    ? tried
    : { askedAt: 0, failedAt: 0, failures: 0, overtaken: tried?.overtaken };
};
const writeTried = ({ dir }: MacFeed, tried: Tried) =>
  writeFile(join(dir, "tried.json"), JSON.stringify(tried));

/** The newest public release's own feed. */
const readPublicFeed = ({ run }: MacFeed) =>
  run([
    ...["gh", "release", "download"],
    ...["--pattern", "appcast.xml", "--output", "-"],
  ]);

const readFacts = async (
  feed: MacFeed,
  commit: string,
  publicFeed: string
): Promise<FeedFacts> => {
  const { dir, installed, now, run } = feed;
  const version = promotedVersionOf(
    lines(await run(["git", "tag", "--points-at", commit]))
  );
  const [runs, offered, installedVersion, tried, tagged] = await Promise.all([
    run([
      ...["gh", "run", "list", "--workflow", "release.yml", "--limit", "50"],
      ...["--event", "workflow_dispatch", "--json"],
      "attempt,conclusion,startedAt,databaseId,displayTitle,headSha,status",
    ]),
    readFile(join(dir, "appcast.xml"), "utf-8"),
    readInfo(installed, "CFBundleVersion", run),
    readTried(feed, version),
    run([
      ...["git", "for-each-ref", "refs/tags/v*"],
      "--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname:short)",
    ]),
  ]);
  const signing = SigningRuns.parse(JSON.parse(runs));
  const unbuilt = buildsOf(signing, commit).filter(
    (build) => build.status === "completed" && build.conclusion !== "success"
  );
  const starved: number[] = [];
  for (const { databaseId } of unbuilt) {
    const jobs = ["gh", "run", "view", String(databaseId), "--json", "jobs"];
    if (isStarved(await run(jobs))) {
      starved.push(databaseId);
    }
  }
  return {
    built: builtVersionsOf(signing, lines(tagged), commit, now()),
    commit,
    installed: installedVersion,
    now: now(),
    offered: offeredVersionOf(offered),
    published: offeredVersionOf(publicFeed),
    runs: signing,
    starved,
    tried,
    version,
  };
};

/** What came since the installed version: commit subjects, public already. */
const readChanges = async (run: Run, installed: string, commit: string) =>
  lines(
    await run([
      ...["git", "log", "--first-parent", `--max-count=${MAX_CHANGES}`],
      ...["--format=%s", `v${installed}..${commit}`],
    ])
  );

/** Offers CI's build once it proves to be this version, signed as the installed app, whole and newer. */
const take = async (
  feed: MacFeed,
  since: string,
  { commit, run: id, version }: BuiltVersion
) => {
  const { installed, origin, run } = feed;
  await withScratchDir("life-mac-feed-", async (dir) => {
    await run([
      ...["gh", "run", "download", String(id)],
      ...["--name", "mac-release", "--dir", dir],
    ]);
    const zip = join(dir, `Life-${version}.zip`);
    const appcast = join(dir, "updates", "appcast.xml");
    const app = await unpack(zip, join(dir, "app"), run);
    const built = await readInfo(app, "CFBundleVersion", run);
    if (built !== version) {
      throw new Error(`the build of ${version} says it is ${built}`);
    }
    await checkUpdate(app, zip, appcast, installed, commit, run);
    const shape = await readFile(
      join(app, "Contents", "Resources", "rollback-shape.txt"),
      "utf-8"
    );
    await publish(
      feed,
      feedEntryOf(await readFile(appcast, "utf-8"), {
        changes: await readChanges(run, since, commit),
        origin,
        shape: shape.trim(),
        version,
      }),
      zip
    );
  });
};

const ask = async (feed: MacFeed, facts: FeedFacts, version: string) => {
  // Kept before the call: a request that timed out may still have started one.
  await writeTried(feed, { ...facts.tried, askedAt: facts.now, version });
  await feed.run([
    ...["gh", "workflow", "run", "release.yml", "--ref", "production"],
    ...["-f", `version=${version}`, "-f", "mac_only=true"],
  ]);
};

/** One step for production's `commit`: what it did, and how many times this version failed when it just did. */
export const feedStep = async (
  feed: MacFeed,
  commit: string
): Promise<{ failures?: number; said: string }> => {
  const publicFeed = await readPublicFeed(feed);
  const facts = await readFacts(feed, commit, publicFeed);
  const step = feedStepOf(facts);
  const { published, tried, version } = facts;
  // Life looks once an hour by itself: this asks it to look now, as the phone's own button does.
  const offer = (offered: string) => {
    requestHostUpdate(feed.updateDir, feed.now(), "enabled");
    return { said: `OFFERED ${offered}` };
  };
  if (step.do === "public") {
    await publish(feed, publicFeed);
    return offer(published);
  }
  if (version === undefined || step.do === "nothing" || step.do === "wait") {
    return { said: "" };
  }
  if (step.do === "ask") {
    await ask(feed, facts, version);
    return { said: `asked for ${version}` };
  }
  if (step.do === "rerun") {
    await feed.run(["gh", "run", "rerun", String(step.run), "--failed"]);
    return { said: `GitHub had no Mac for ${version}: asked again` };
  }
  if (step.do === "take-overtaken") {
    // One try, kept before it starts: release-main.sh stops this whole process after its time limit. The newest version
    // is on its way, and only its own failures count.
    await writeTried(feed, { ...tried, overtaken: step.version, version });
    try {
      await take(feed, facts.installed, step);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { said: `${step.version}, overtaken, not offered: ${reason}` };
    }
    return offer(step.version);
  }
  try {
    if (step.do !== "take") {
      throw new Error(`${version} failed to build ${MAX_FAILURES} times`);
    }
    await take(feed, facts.installed, { commit, run: step.run, version });
  } catch (error) {
    const failures = step.do === "give-up" ? MAX_FAILURES : tried.failures + 1;
    await writeTried(feed, {
      ...tried,
      failedAt: feed.now(),
      failures,
      version,
    });
    return {
      failures,
      said: error instanceof Error ? error.message : String(error),
    };
  }
  return offer(version);
};

if (import.meta.main) {
  const usage = "Usage: bun scripts/release/mac-feed.ts <commit>";
  const {
    positionals: [commit = ""],
  } = parseScriptArgs({ allowPositionals: true, usage });
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    throw new Error(usage);
  }
  const otaDir = releaseOutputDir("ota");
  const feedDir = join(otaDir, "mac");
  if (existsSync(join(feedDir, "appcast.xml"))) {
    const { origin } = z
      .object({ origin: z.url({ protocol: /^https$/u }) })
      .parse(await Bun.file(join(otaDir, "config.json")).json());
    const { failures = 0, said } = await feedStep(
      {
        dir: feedDir,
        installed: INSTALLED,
        now: Date.now,
        origin,
        run: (cmd) => execOk(cmd, { timeout: 7 * MIN }),
        updateDir: UPDATE_DIR,
      },
      commit
    );
    if (said !== "") {
      print(said);
    }
    process.exitCode = failures >= MAX_FAILURES ? FAILED : 0;
  }
}
