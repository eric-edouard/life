import { setTimeout as pause } from "node:timers/promises";

// The gateway is one thread: while a read computes, his dictation's live words and every other request wait on it.

/**
 * How long a long read stands aside. A forwarded request needs several turns of the loop (the phone's link, loopback, the
 * voice server), so `setImmediate`'s single turn let one through only after three or four of a read's steps.
 */
const STAND_ASIDE_MS = 10;
/** Lets the requests waiting on this process run between two steps of a long read. */
export const letWaitingRequestsRun = () => pause(STAND_ASIDE_MS);
