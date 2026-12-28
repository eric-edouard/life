// GitHub gave a promotion's packaged Mac check no Mac, and can rerun it only once the whole run has ended: the promoter
// asks for that check alone in a spare run at once, and accepts it if it passes in time (docs/workflow.md).
import { z } from "zod";

import type { Io } from "./promotion-io";
import {
  deletePackageRecord,
  readPackageRecord,
  spareTitleOf,
  writePackageRecord,
} from "./promotion-package";
import type { JobRecord, RunRecord } from "./promotion-run";
import {
  cancelRun,
  isPackageStarved,
  packagedPassOf,
  readJobs,
  readRun,
} from "./promotion-run";
import type { PromotionState } from "./promotion-state";
import { shortOf } from "./promotion-state";

const MINUTE = 60_000;
const SPARE_WAIT_MINUTES = 75;
/** How long after asking a spare may still pass: its job's own limit, and a wait for a Mac. */
const SPARE_WAIT_MS: number = SPARE_WAIT_MINUTES * MINUTE;
const RUN_ID = "workflow_run_id";

const dispatchAnswerSchema = z.object({
  [RUN_ID]: z.number().int().positive(),
});

/** `none`: the packaged job needs no spare, or its spare can no longer answer. */
type SpareStanding = "accepted" | "none" | "waiting";

/** Dispatches the packaged Mac check alone on the candidate's branch. GitHub names the new run only when asked to. */
const dispatchSpare = (
  io: Io,
  branch: string,
  primary: number
): number | undefined => {
  const res = io.gh([
    "api",
    "-X",
    "POST",
    `repos/${io.repository}/actions/workflows/portable.yml/dispatches`,
    "-f",
    `ref=${branch}`,
    "-f",
    "inputs[group]=mac-e2e",
    "-f",
    `inputs[title]=${spareTitleOf(primary)}`,
    "-F",
    "return_run_details=true",
  ]);
  try {
    return dispatchAnswerSchema.parse(JSON.parse(res.stdout))[RUN_ID];
  } catch {
    return undefined;
  }
};

/** Asks once per starved run, and accepts the spare the first time it is seen to have passed in time. */
const followSpare = async (
  io: Io,
  state: PromotionState,
  hosted: { jobs: JobRecord[]; run: RunRecord }
): Promise<SpareStanding> => {
  const candidate = state.candidate ?? "";
  const { jobs, run } = hosted;
  if (!isPackageStarved(jobs)) {
    return "none";
  }
  const record = await readPackageRecord(io.common, candidate, run.id);
  if (record === undefined) {
    const asked = { askedAt: io.now(), isAccepted: false, primary: run.id };
    // Before the dispatch: a restart or a lost answer never asks twice.
    await writePackageRecord(io.common, candidate, asked);
    const spare = dispatchSpare(io, state.branch ?? "", run.id);
    await writePackageRecord(io.common, candidate, { ...asked, spare });
    await io.log(
      `GitHub gave ${shortOf(candidate)}'s packaged Mac check no Mac: ${spare === undefined ? "could not ask for it again on its own" : `asked again in run ${spare}`}`
    );
    return spare === undefined ? "none" : "waiting";
  }
  if (record.isAccepted) {
    return "accepted";
  }
  if (record.spare === undefined) {
    return "none";
  }
  const deadline = record.askedAt + SPARE_WAIT_MS;
  const spare = readRun(io, record.spare);
  const spareJobs = spare && readJobs(io, record.spare);
  if (spare?.status === "completed" && spareJobs !== undefined) {
    const passedAt = packagedPassOf(run, spare, spareJobs);
    if (passedAt === undefined || passedAt > deadline) {
      return "none";
    }
    await writePackageRecord(io.common, candidate, {
      ...record,
      isAccepted: true,
    });
    await io.log(
      `${shortOf(candidate)}'s packaged Mac check passed in run ${record.spare}`
    );
    return "accepted";
  }
  return io.now() < deadline ? "waiting" : "none";
};

/** Gives a spare up: its record first, so it can never count, then the run, which holds the slot for packaged checks. */
const withdrawSpare = async (io: Io, candidate = ""): Promise<void> => {
  const record = await readPackageRecord(io.common, candidate);
  await deletePackageRecord(io.common, candidate);
  if (record?.isAccepted === false) {
    cancelRun(io, record.spare);
  }
};

export { followSpare, SPARE_WAIT_MS, withdrawSpare };
