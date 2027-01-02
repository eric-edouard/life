// Remote crash, error and health reporting: MetricKit diagnostics and daily metrics from the
// phone, every error the owner saw in the app, the server's own failures, and small capture-health
// heartbeats. States, counts, call stacks and shortened error messages only: never audio,
// transcripts, names, places, coordinates or request bodies. Kept RETENTION_DAYS after arrival.

import { z } from "@hono/zod-openapi";
import { clock, DAY } from "@life/server/src/core/clock";
import {
  repeatBucketOf,
  reportToDeveloper,
} from "@life/server/src/core/developer-reporting";
import type { VoiceStage } from "@life/server/src/core/developer-reporting";
import type { Db } from "@voice/db";
import { diagnosticKinds, diagnostics, heartbeats } from "@voice/db/schema";
import { and, desc, eq, gte, lt } from "drizzle-orm";

import { BinaryUuid, Build, Count, Instant, Short } from "../../shared/index";

const RETENTION_DAYS = 90;
// One call stack, flattened depth-first in MetricKit's own nesting: a frame at depth d+1 is a
// sub-frame of the closest frame above it at depth d. Address minus offset is the load address.
const Frame = z.object({
  address: Count.optional(),
  binaryName: Short.optional(),
  binaryUUID: BinaryUuid.optional(),
  depth: z.int().min(0).max(4096),
  offsetIntoBinaryTextSegment: Count.optional(),
  sampleCount: Count.optional(),
});
type Frame = z.infer<typeof Frame>;
const CallStack = z.object({
  frames: z.array(Frame).max(8192),
  threadAttributed: z.boolean(),
});
type CallStack = z.infer<typeof CallStack>;

// An error the owner saw in the app (`app_error`) or a 500 the server answered (`server_error`).
const ErrorDetail = z.object({
  code: z.int().optional().describe("The NSError code."),
  count: z
    .int()
    .min(1)
    .default(1)
    .describe("Repeats within the hour, sent again under the same id."),
  domain: Short.optional().describe("The NSError domain."),
  file: Short.optional(),
  httpStatus: z.int().optional().describe("The server's answer, if any."),
  line: Count.optional(),
  message: z.string().max(1000).describe("Shortened."),
  method: Short.optional(),
  route: Short.optional(),
  serverCode: Short.optional().describe("The server's `Error.error`."),
  stack: z.string().max(8000).optional().describe("A server error's frames."),
  type: Short,
});

export const DiagnosticUpload = z
  .object({
    begin: Instant,
    binaries: z
      .array(z.object({ name: Short, uuid: BinaryUuid }))
      .max(1024)
      .describe(
        "Every binary in the call stacks: the app's UUIDs are its dSYMs'."
      ),
    build: Build.describe("The build and OS the diagnostic was recorded on."),
    bytesWritten: z.number().nonnegative().optional(),
    callStacks: z.array(CallStack).max(4096),
    crash: z
      .object({
        exceptionCode: z.number().nonnegative().optional(),
        exceptionType: z.int().optional(),
        objcException: z
          .object({
            className: Short,
            formatString: z.string().max(1000),
            name: Short,
            type: Short,
          })
          .optional()
          .describe("Never the composed message or its arguments."),
        signal: z.int().optional(),
        terminationCategory: Short.optional(),
        terminationReason: z.string().max(1000).optional(),
      })
      .optional(),
    durationSeconds: z
      .number()
      .nonnegative()
      .optional()
      .describe("A hang's duration, or a CPU exception's CPU time."),
    end: Instant,
    error: ErrorDetail.optional(),
    id: z.uuid(),
    kind: z.enum(diagnosticKinds),
    metrics: z
      .record(z.string().regex(/^[a-zA-Z]\w{0,63}$/), z.number())
      .refine((m) => Object.keys(m).length <= 200, "at most 200 metrics")
      .optional()
      .describe(
        "A day of MetricKit metrics, numbers only: seconds, bytes, counts."
      ),
    truncated: z
      .boolean()
      .default(false)
      .describe("The phone dropped frames past its cap."),
  })
  .openapi("DiagnosticUpload");
export type DiagnosticUpload = z.infer<typeof DiagnosticUpload>;

export const Diagnostic = DiagnosticUpload.extend({
  receivedAt: Instant,
  signature: z.string(),
}).openapi("Diagnostic");

// Case names of the app's enums (Capture), without their payloads.

// The first `n` frames down the first path of a stack: depth 0, its first sub-frame, ...
export function topFrames(stack: CallStack | undefined, n: number): Frame[] {
  const path: Frame[] = [];
  for (const frame of stack?.frames ?? []) {
    if (path.length === n || frame.depth < path.length) {
      break;
    }
    if (frame.depth === path.length) {
      path.push(frame);
    }
  }
  return path;
}

export const attributedStack = (d: DiagnosticUpload) =>
  d.callStacks.find((s) => s.threadAttributed) ?? d.callStacks[0];

export const frameLabel = (f: Frame) =>
  `${f.binaryName ?? "?"}+0x${(f.offsetIntoBinaryTextSegment ?? 0).toString(16)}`;

type ErrorDetail = z.infer<typeof ErrorDetail>;

function errorLines(error: ErrorDetail, since: string, stackLines: number) {
  const where =
    error.file !== undefined && error.file !== ""
      ? `${error.file}:${error.line}`
      : `${error.method} ${error.route}`;
  const code = [
    error.domain !== undefined && error.domain !== ""
      ? `${error.domain} ${error.code}`
      : undefined,
    error.httpStatus !== undefined && error.httpStatus !== 0
      ? `HTTP ${error.httpStatus}`
      : undefined,
    error.serverCode,
  ].filter(Boolean);
  const stack = error.stack?.split("\n").slice(0, stackLines) ?? [];
  return [
    `${where}  ${error.type}  ${error.count}x since ${since}`,
    ...(code.length > 0 ? [code.join(", ")] : []),
    error.message,
    ...stack.map((line) => `  ${line.trim()}`),
  ];
}

// What went wrong, in a few lines for reading: the cause, and an error's detail and stack.
export function problemLines(d: DiagnosticUpload, stackLines = 64): string[] {
  const { crash, error } = d;
  const cause = [
    crash?.objcException &&
      `${crash.objcException.name}: ${crash.objcException.formatString}`,
    crash?.terminationCategory,
    crash?.terminationReason,
    crash?.signal === undefined ? null : `signal ${crash.signal}`,
    crash?.exceptionType === undefined
      ? null
      : `exception type ${crash.exceptionType}`,
    d.durationSeconds === undefined ? null : `${d.durationSeconds} s`,
    d.bytesWritten === undefined
      ? null
      : `${Math.round(d.bytesWritten / 1e6)} MB written`,
  ].filter(Boolean);
  return [
    ...(cause.length > 0 ? [cause.join("; ")] : []),
    ...(error ? errorLines(error, d.begin, stackLines) : []),
  ];
}

// The app's own binaries in a diagnostic, whose dSYMs symbolicate it: Life, its widgets and the
// Watch's. MetricKit sometimes leaves the app's name out, so a nameless binary counts as the app's.
const APP_BINARY = /^life/i;
export const appBinaryUUIDs = (d: DiagnosticUpload) => [
  ...new Set(
    d.callStacks.flatMap((s) =>
      s.frames
        .filter(
          (f) =>
            f.binaryName === undefined ||
            f.binaryName === "" ||
            APP_BINARY.test(f.binaryName)
        )
        .map((f) => f.binaryUUID)
        .filter((uuid) => uuid !== undefined)
    )
  ),
];

// Groups repeats of one problem within a build: kind, cause, and the top three frames of the
// attributed thread. Offsets move between builds, so a new build starts new signatures.
// An error groups by where it was caught and what it was, across builds.
export function signatureOf(d: DiagnosticUpload): string {
  if (d.kind === "metrics") {
    return "metrics";
  }
  if (d.error) {
    const e = d.error;
    return [
      d.kind,
      e.file !== undefined && e.file !== ""
        ? `${e.file}:${e.line}`
        : `${e.method} ${e.route}`,
      e.type,
      e.code === undefined ? undefined : `code ${e.code}`,
      e.httpStatus?.toString(),
      e.serverCode,
    ]
      .filter(Boolean)
      .join(" | ");
  }
  const { crash } = d;
  const cause =
    crash?.objcException?.name ??
    crash?.terminationCategory ??
    (crash?.signal === undefined ? undefined : `signal ${crash.signal}`);
  const frames = topFrames(attributedStack(d), 3).map(frameLabel);
  return [d.kind, cause, ...frames].filter(Boolean).join(" | ");
}

// Drops what is older than the retention. Run after every upload: cheap at this volume.
export function pruneDeviceReports(db: Db, now = clock()) {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY);
  db.delete(diagnostics).where(lt(diagnostics.receivedAt, cutoff)).run();
  db.delete(heartbeats).where(lt(heartbeats.receivedAt, cutoff)).run();
}

const PHONE_BUILD = /^(?:[0-9]{8}\.[0-9]{4}|[0-9]{1,10})$/u;

function voiceStageOf(d: DiagnosticUpload): VoiceStage | undefined {
  if (d.kind !== "server_error") {
    return undefined;
  }
  if (d.error?.method !== "background") {
    return "http_route";
  }
  const route = (d.error.route ?? "").toLowerCase();
  if (
    route.includes("identity") ||
    route.includes("embed") ||
    route.includes("diariz")
  ) {
    return "identity";
  }
  if (
    route.includes("job") ||
    route.includes("transcri") ||
    route.includes("compress")
  ) {
    return "transcribe_job";
  }
  if (route.includes("cutter")) return "cutter";
  if (route.includes("group")) return "grouping";
  if (route.includes("excerpt")) return "excerpts";
  if (route.includes("heylife") || route.includes("hey life"))
    return "hey_life";
  if (route.includes("wake") || route.includes("flywheel"))
    return "wake_flywheel";
  if (route.includes("tier")) return "audio_tiering";
  if (route.includes("cold pack")) return "cold_pack";
  if (route.includes("backup")) return "backup";
  if (route.includes("reconcil")) return "reconcile";
  if (route.includes("crash")) return "crash";
  return "other";
}

function diagnosticContextOf(
  d: DiagnosticUpload,
  repeatBucket?: ReturnType<typeof repeatBucketOf>
) {
  const platform =
    d.kind === "server_error"
      ? process.platform === "win32"
        ? ("windows" as const)
        : ("macos" as const)
      : /^(?:iOS|iPadOS)\b/i.test(d.build.os)
        ? ("ios" as const)
        : /^Android\b/i.test(d.build.os)
          ? ("android" as const)
          : undefined;
  const phoneBuild =
    d.kind !== "server_error" && PHONE_BUILD.test(d.build.appBuild)
      ? d.build.appBuild
      : undefined;
  const status = d.error?.httpStatus;
  const httpStatus =
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
      ? status
      : undefined;
  const voiceStage = voiceStageOf(d);
  return platform !== undefined ||
    phoneBuild !== undefined ||
    httpStatus !== undefined ||
    voiceStage !== undefined ||
    repeatBucket !== undefined
    ? {
        ...(platform ? { platform } : {}),
        ...(phoneBuild !== undefined ? { phoneBuild } : {}),
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        ...(voiceStage !== undefined ? { voiceStage } : {}),
        ...(repeatBucket !== undefined ? { repeatBucket } : {}),
      }
    : undefined;
}

// Returns whether it was stored; a retried upload with the same id changes nothing, except an
// app or server error, whose repeats within the hour come again with a higher count and replace it.
export function storeDiagnostic(db: Db, d: DiagnosticUpload): boolean {
  const signature = signatureOf(d);
  const insert = db.insert(diagnostics).values({
    appBuild: d.build.appBuild,
    appVersion: d.build.appVersion,
    body: d,
    id: d.id,
    kind: d.kind,
    signature,
  });
  const [inserted] = insert
    .onConflictDoNothing()
    .returning({ id: diagnostics.id })
    .all();
  const isRepeat =
    inserted === undefined &&
    (d.kind === "app_error" || d.kind === "server_error");
  let previousCount: number | undefined;
  if (isRepeat) {
    const prevRow = db
      .select({ body: diagnostics.body })
      .from(diagnostics)
      .where(eq(diagnostics.id, d.id))
      .get();
    const prevBody = DiagnosticUpload.safeParse(prevRow?.body);
    previousCount = prevBody.success ? prevBody.data.error?.count : undefined;
    db.update(diagnostics)
      .set({ body: d, signature })
      .where(eq(diagnostics.id, d.id))
      .run();
  }
  const newCount = d.error?.count ?? 1;
  const newBucket = repeatBucketOf(newCount);
  const crossedRepeatBucket =
    isRepeat &&
    previousCount !== undefined &&
    newCount > previousCount &&
    repeatBucketOf(previousCount) !== newBucket;
  if ((inserted !== undefined || crossedRepeatBucket) && d.kind !== "metrics") {
    const context = diagnosticContextOf(
      d,
      crossedRepeatBucket ? newBucket : undefined
    );
    if (context) {
      reportToDeveloper(
        Bun.env.LIFE_STATE_DIR,
        d.kind,
        Date.parse(d.begin),
        context
      );
    } else {
      reportToDeveloper(Bun.env.LIFE_STATE_DIR, d.kind, Date.parse(d.begin));
    }
  }
  pruneDeviceReports(db);
  return inserted !== undefined || isRepeat;
}

// A failed query's message carries its parameters, which can be transcript text, so they go.
// Its cause (SQLite's reason) comes first, so the cut never drops it.

// A failure of the server's, kept like an app error so one reading covers both: a route's 500
// (app.ts) or a background step's (`reportError`). Only the stack's frames: its first line repeats
// the message in full. Repeats of one signature within the hour are one row with a count. Never
// throws: a store that fails (a full disk) only logs.

// A background step's failure nobody awaits: logged, and kept as a server error (route `what`)
// that the daily triage reads.

// Runs `work` and reports, never throws, what it throws (`reportError`). Async work does the
// same with `.catch`.

// The zone the owner was in at `at`: that of the newest heartbeat observed by then that names one,
// else, before them all, of the oldest (as Life's `zoneAt`). Without `at`, the newest (a late
// delivery of an older heartbeat doesn't move it back). Zones are checked when a heartbeat is stored.

// The owner's zone now. At startup and after each heartbeat.

export function listDiagnostics(
  db: Db,
  {
    id,
    kind,
    limit,
    since,
  }: {
    id?: string | undefined;
    kind?: DiagnosticUpload["kind"] | undefined;
    limit: number;
    since?: string | undefined;
  }
): z.infer<typeof Diagnostic>[] {
  const rows = db
    .select()
    .from(diagnostics)
    .where(
      and(
        id !== undefined && id !== "" ? eq(diagnostics.id, id) : undefined,
        since !== undefined && since !== ""
          ? gte(diagnostics.receivedAt, new Date(since))
          : undefined,
        kind ? eq(diagnostics.kind, kind) : undefined
      )
    )
    .orderBy(desc(diagnostics.receivedAt))
    .limit(limit)
    .all();
  return rows.map((r) => ({
    ...DiagnosticUpload.parse(r.body),
    receivedAt: r.receivedAt.toISOString(),
    signature: r.signature,
  }));
}

// Whether the Pendant records, by the one rule every reader uses (docs/processing.md, Latency):
// the last confirmed state, which the phone keeps across a lost link, else what it sees now.
