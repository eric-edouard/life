// The Windows setup page's one door to its server: a helper command through the supervisor (`POST /run`) and the
// page's own JSON reads, both behind the key in `S`.

import { S } from "./setup-state.js";

const authKey = () =>
  /** @type {{ key: string }} */ (/** @type {unknown} */ (S)).key;

/**
 * @param {unknown} err
 * @param {AbortSignal | undefined} signal
 */
const isAbortError = (err, signal) =>
  signal?.aborted === true ||
  (err instanceof Error && err.name === "AbortError");

const lostConnection = () => ({
  code: -1,
  error:
    "Life lost the connection. Reopen setup from the tray to check what finished.",
  lines: /** @type {string[]} */ ([]),
  out: "",
});

/** @param {string[]} lines */
const abortedResult = (lines) => ({
  aborted: true,
  code: -1,
  error: "Cancelled.",
  lines,
  out: lines.join("\n"),
});

/**
 * @param {string} buffer
 * @param {(line: string) => void} keep
 */
const flushChunkLines = (buffer, keep) => {
  const parts = buffer.split("\n");
  const tail = parts.pop() ?? "";
  for (const line of parts) {
    keep(line);
  }
  return tail;
};

/** A streamed answer's lines, each to `onLine` as it comes.
 * @param {ReadableStream<Uint8Array>} body
 * @param {((line: string) => void) | undefined} onLine
 * @returns {Promise<string[]>} */
export const readStreamLines = async (body, onLine) => {
  /** @type {string[]} */
  const lines = [];
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  /** @param {string} line */
  const keep = (line) => {
    lines.push(line);
    onLine?.(line);
  };
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    buffer = flushChunkLines(
      buffer + decoder.decode(read.value, { stream: true }),
      keep
    );
  }
  if (buffer) {
    keep(buffer);
  }
  return lines;
};

/** @param {string[]} lines */
const parseStreamResult = (lines) => {
  let code = -1;
  let error = "";
  /** @type {string[]} */
  const out = [];
  for (const line of lines) {
    if (line.startsWith("exit: ")) {
      code = Number(line.slice(6));
    } else if (line.startsWith("error: ")) {
      error = line.slice(7);
    } else {
      out.push(line);
    }
  }
  return { code, error, lines: out, out: out.join("\n") };
};

/** One helper command's lines as they come (each to `onLine`), and its exit: `exit: <code>` is the server's last line, an
 * `error:` line carries what the command said of its failure.
 * @param {string[]} args
 * @param {string | undefined} [input]
 * @param {((line: string) => void) | undefined} [onLine]
 * @param {AbortSignal | undefined} [signal] */
export async function runCommand(args, input, onLine, signal) {
  /** @type {Response} */
  let reply;
  try {
    reply = await fetch("/run", {
      body: JSON.stringify({ args, input }),
      headers: {
        authorization: `Bearer ${authKey()}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal,
    });
  } catch (error) {
    if (isAbortError(error, signal)) {
      return abortedResult([]);
    }
    return lostConnection();
  }
  if (!reply.ok || reply.body === null) {
    return {
      code: -1,
      error: "Life refused that.",
      lines: /** @type {string[]} */ ([]),
      out: "",
    };
  }
  try {
    const lines = await readStreamLines(reply.body, onLine);
    return parseStreamResult(lines);
  } catch (error) {
    if (isAbortError(error, signal)) {
      return abortedResult([]);
    }
    return lostConnection();
  }
}

/** A command's JSON answer, or null.
 * @param {string} out
 * @returns {unknown} */
export function json(out) {
  try {
    return /** @type {unknown} */ (JSON.parse(out));
  } catch {
    return null;
  }
}

/** How long a read of the page's own server may take: past it, Life counts as not answering (a hung supervisor). */
export const READ_TIMEOUT_MS = 10_000;

/** How long `/integrations` may take: it checks the engine and voice on the way, slow on a busy PC but never hung. */
export const SLOW_READ_TIMEOUT_MS = 60_000;

/** One JSON answer of the page's own server (`/integrations`, `/app`, `/settings`), or null, also after `timeoutMs`
 * without an answer.
 * @param {string} path
 * @param {number} [timeoutMs]
 * @returns {Promise<unknown>} */
export async function readJson(path, timeoutMs = READ_TIMEOUT_MS) {
  try {
    const reply = await fetch(path, {
      headers: { authorization: `Bearer ${authKey()}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return reply.ok ? /** @type {unknown} */ (await reply.json()) : null;
  } catch {
    // Keep the last good status. The next poll retries the read.
    return null;
  }
}

let lastReport = Promise.resolve();
let reportGeneration = 0;

export function stopQueuedReports() {
  reportGeneration += 1;
  lastReport = Promise.resolve();
}
/** The step the page now shows, for setup's progress report (`POST /event`); the server drops it once he turned it off.
 * The first screen is reported by its Start alone (`isStart`), and nothing before it: he can say no there first. One
 * report after another, so Start's is always the first the server hears.
 * @param {string} step
 * @param {boolean} [isStart] */
export function reportStep(step, isStart = false) {
  const reporting =
    /** @type {{ reportSaving: boolean, reportFailed: boolean, reportWanted: boolean | null }} */ (
      /** @type {unknown} */ (S)
    );
  if (
    reporting.reportSaving ||
    reporting.reportFailed ||
    reporting.reportWanted !== null ||
    (step === "computer" && !isStart)
  ) {
    return;
  }
  const generation = reportGeneration;
  lastReport = lastReport.then(() =>
    generation === reportGeneration ? sendReport(step) : undefined
  );
}

/** @param {string} step */
const sendReport = (step) =>
  fetch("/event", {
    body: JSON.stringify({ step }),
    headers: {
      authorization: `Bearer ${authKey()}`,
      "content-type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  }).then(
    () => undefined,
    () => undefined // A lost report changes nothing on the page.
  );

/** Reads the durable machine-local first-run cursor from the authenticated setup server.
 * @returns {Promise<string | null>} */
export async function fetchSetupCursor() {
  const reply = await readJson("/setup-cursor");
  return typeof reply === "object" &&
    reply !== null &&
    "step" in reply &&
    typeof reply.step === "string"
    ? reply.step
    : null;
}

/** Persists an allowlisted first-run cursor (or clears it with null), independent of telemetry.
 * @param {string | null} step */
export async function postSetupCursor(step) {
  try {
    const reply = await fetch("/setup-cursor", {
      body: JSON.stringify({ step }),
      headers: {
        authorization: `Bearer ${authKey()}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    return reply.ok;
  } catch {
    return false;
  }
}

export default null;
