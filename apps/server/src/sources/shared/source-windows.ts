import { DAY } from "../../core/clock";

// Time-window constants shared across capture sources (dedup tolerances, bounded call scans).

/** How close two times are for one message seen twice with the same words (a bridge stamps its own). */
export const SAME_WITHIN = 2000;

/** Upper bound on a call's length, so a poll never scans unbounded history. */
export const MAX_CALL = 2 * DAY;
