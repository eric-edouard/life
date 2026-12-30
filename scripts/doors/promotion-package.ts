// The record of the one spare run the promoter asked for when GitHub gave a promotion's packaged Mac check no Mac
// (promotion-spare.ts asks, accepts and withdraws; promotion-run.ts settles). It sits beside the own Mac's Swift receipt.
// Only an accepted record counts, for exactly its primary run. A deleted one never counts again.
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { evidenceDirOf } from "./promotion-state";

const JSON_INDENT = 2;
const SPARE_TITLE = "Mac package for run ";

const PackageRecordSchema = z.strictObject({
  /** When the promoter asked (epoch ms): a spare that ends too late is never accepted. */
  askedAt: z.number().int().positive(),
  /** Set by the promoter alone, once the spare passed in time. */
  isAccepted: z.boolean(),
  /** The promotion run whose packaged job never started. */
  primary: z.number().int().positive(),
  /** The spare run's id, from GitHub's answer to the dispatch. Absent: the answer was lost, and nothing is looked for. */
  spare: z.number().int().positive().optional(),
});
type PackageRecord = z.infer<typeof PackageRecordSchema>;

const SPARE_WAIT_MINUTES = 75;
/** How long after asking a spare may still pass: its job's own limit, and a wait for a Mac. */
const SPARE_WAIT_MS: number = SPARE_WAIT_MINUTES * 60_000;
const spareDeadlineOf = (record: PackageRecord): number =>
  record.askedAt + SPARE_WAIT_MS;

const recordPathOf = (common: string, candidate: string): string =>
  join(evidenceDirOf(common), `${candidate}-package.json`);

/** This candidate's record for exactly this primary run. Unreadable or another shape is no record. */
const readPackageRecord = async (
  common: string,
  candidate: string,
  primary?: number
): Promise<PackageRecord | undefined> => {
  try {
    const record = PackageRecordSchema.parse(
      await Bun.file(recordPathOf(common, candidate)).json()
    );
    return primary === undefined || record.primary === primary
      ? record
      : undefined;
  } catch {
    return undefined;
  }
};

const writePackageRecord = async (
  common: string,
  candidate: string,
  record: PackageRecord
): Promise<void> => {
  const path = recordPathOf(common, candidate);
  await mkdir(evidenceDirOf(common), { recursive: true });
  await writeFile(
    `${path}.tmp`,
    `${JSON.stringify(record, undefined, JSON_INDENT)}\n`
  );
  await rename(`${path}.tmp`, path);
};

const deletePackageRecord = (
  common: string,
  candidate: string
): Promise<void> => rm(recordPathOf(common, candidate), { force: true });

/** The spare's title: it names its primary run and never reads as a promotion's own (`PROMOTION_TITLE`). */
const spareTitleOf = (primary: number): string => `${SPARE_TITLE}${primary}`;
const isSpareTitle = (title: string): boolean => title.startsWith(SPARE_TITLE);

export type { PackageRecord };
export {
  deletePackageRecord,
  isSpareTitle,
  readPackageRecord,
  SPARE_WAIT_MS,
  spareDeadlineOf,
  spareTitleOf,
  writePackageRecord,
};
