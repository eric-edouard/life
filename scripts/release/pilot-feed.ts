// The signing Mac reads Apple only. External availability can change long after internal delivery.
import { resolve } from "node:path";

import { realTime, SECOND } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import type { AscRunner } from "./testflight-state";
import {
  defaultAscRunner,
  pinnedBuildNumberOf,
  readIosProjectConfig,
} from "./testflight-state";

const ref = "refs/heads/pilot-ios";
const file = "pilot-ios.json";
const id = z.string().regex(/^[A-Za-z0-9-]+$/u);
const item = z.object({ id });
const page = z.object({
  data: z.array(item),
  links: z.object({ next: z.null().optional() }).optional(),
});
const build = item.extend({
  attributes: z.object({
    expired: z.boolean().optional(),
    expirationDate: z.iso.datetime({ offset: true }),
    processingState: z.string(),
    // Apple drops the leading zero of a build made before 10:00 UTC.
    version: z
      .string()
      .transform(pinnedBuildNumberOf)
      .pipe(z.string().regex(/^\d{8}\.([01]\d|2[0-3])[0-5]\d$/u)),
  }),
});
const detail = z.object({
  data: z.object({
    attributes: z.object({ externalBuildState: z.string().min(1) }),
  }),
});

const readAscJson = async (asc: AscRunner, args: string[]): Promise<unknown> =>
  JSON.parse(await asc([...args, "--output", "json"], 20 * SECOND));

/** The app's one external TestFlight group (pilots join it by public link); refuses zero or several. */
export async function readExternalGroupId(
  appId: string,
  asc: AscRunner = defaultAscRunner
): Promise<string> {
  const [group] = page
    .extend({ data: z.tuple([item]) })
    .parse(
      await readAscJson(asc, [
        "testflight",
        "groups",
        "list",
        "--app",
        appId,
        "--external",
        "--paginate",
      ])
    ).data;
  return group.id;
}

/** Ids of the builds linked to a TestFlight group. */
async function readGroupBuildIds(
  groupId: string,
  asc: AscRunner = defaultAscRunner
): Promise<string[]> {
  return page
    .parse(
      await readAscJson(asc, [
        "testflight",
        "groups",
        "links",
        "view",
        "--group-id",
        groupId,
        "--type",
        "builds",
        "--paginate",
      ])
    )
    .data.map((link) => link.id);
}

/** A build's external TestFlight state as Apple reports it (e.g. IN_BETA_TESTING). */
export async function readExternalBuildState(
  buildId: string,
  asc: AscRunner = defaultAscRunner
): Promise<string> {
  return detail.parse(
    await readAscJson(asc, [
      "builds",
      "build-beta-detail",
      "view",
      "--build-id",
      buildId,
    ])
  ).data.attributes.externalBuildState;
}

export async function readExternalPilot(
  bundle: string,
  asc: AscRunner = defaultAscRunner,
  now = realTime()
) {
  const read = (...args: string[]): Promise<unknown> => readAscJson(asc, args);
  const [app] = page
    .extend({ data: z.tuple([item]) })
    .parse(await read("apps", "list", "--bundle-id", bundle)).data;
  const linked = await readGroupBuildIds(
    await readExternalGroupId(app.id, asc),
    asc
  );
  const builds = page
    .extend({ data: z.array(item.passthrough()) })
    .parse(
      await read(
        "builds",
        "list",
        "--app",
        app.id,
        "--platform",
        "IOS",
        "--processing-state",
        "all",
        "--paginate"
      )
    ).data;
  const candidates = linked.map((linkedId) =>
    build.parse(builds.find((b) => b.id === linkedId))
  );
  candidates.sort((a, b) =>
    b.attributes.version.localeCompare(a.attributes.version)
  );
  for (const candidate of candidates) {
    const a = candidate.attributes;
    const expires = Date.parse(a.expirationDate);
    if (a.expired === true || expires <= now || a.processingState !== "VALID")
      continue;
    if (
      (await readExternalBuildState(candidate.id, asc)) === "IN_BETA_TESTING"
    ) {
      return {
        build: a.version,
        expires: new Date(expires).toISOString().replace(".000Z", "Z"),
      };
    }
  }
  return {};
}

// A separate one-file history. No checkout, index changes, force push or write to a code branch.
export async function syncPilotFeed(
  cwd: string,
  read: () => ReturnType<typeof readExternalPilot>,
  publish: boolean
) {
  const git = async (args: string[], stdin?: string) =>
    (
      await execOk(["git", ...args], {
        cwd,
        stdin,
        timeout: 30 * SECOND,
        group: true,
      })
    ).trim();
  const remote = await git(["ls-remote", "--refs", "origin", ref]);
  const parent = remote.split("\t")[0];
  let current = "";
  if (remote.length > 0) {
    if (
      parent === undefined ||
      parent === "" ||
      !/^[a-f0-9]{40}$/u.test(parent) ||
      remote !== parent + "\t" + ref
    )
      throw new Error("Unexpected pilot ref");
    await git([
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "origin",
      parent,
    ]);
    if (
      !/^100644 blob [a-f0-9]{40}\tpilot-ios\.json$/u.test(
        await git(["ls-tree", parent])
      )
    )
      throw new Error("Unexpected pilot tree");
    current = await git(["show", parent + ":" + file]);
  }
  const candidate = JSON.stringify(await read(), null, 2);
  if (candidate === current) return "unchanged";
  if (candidate !== JSON.stringify(await read(), null, 2))
    throw new Error("Apple availability changed during check");
  if (!publish) return candidate;
  const blob = await git(["hash-object", "-w", "--stdin"], candidate + "\n");
  const tree = await git(
    ["mktree"],
    "100644 blob " + blob + "\t" + file + "\n"
  );
  const head = await git([
    "commit-tree",
    tree,
    ...(parent !== undefined && parent !== "" ? ["-p", parent] : []),
    "-m",
    "Sync external iPhone availability",
  ]);
  await git(["push", "origin", head + ":" + ref]);
  return head;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../..");
  const { bundleId } = await readIosProjectConfig(root);
  process.stdout.write(
    `${await syncPilotFeed(
      root,
      () => readExternalPilot(bundleId),
      Bun.argv[2] === "--publish"
    )}\n`
  );
}
