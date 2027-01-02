import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { thrownErrorOf } from "@life/server/src/core/thrown-error";
import type { Db } from "@voice/db";
import { diagnostics } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { serverBuild } from "./build-state";
import { DiagnosticUpload, signatureOf, storeDiagnostic } from "./diagnostics";

export const MESSAGE_CHARS = 300;
export const serverErrorMessage = (e: Error) =>
  [
    e.cause instanceof Error ? e.cause.message : "",
    e.message.split("\nparams:")[0],
  ]
    .filter(Boolean)
    .join(": ")
    .slice(0, MESSAGE_CHARS);
export function storeServerError(
  db: Db,
  error: unknown,
  where: { method: string; route: string }
) {
  const e = thrownErrorOf(error);
  const now = clock().toISOString();
  const failure = {
    count: 1,
    httpStatus: 500,
    message: serverErrorMessage(e),
    method: where.method,
    route: where.route,
    stack: e.stack
      ?.split("\n")
      .filter((line) => line.trimStart().startsWith("at "))
      .join("\n")
      .slice(0, 8000),
    type: e.name,
  };
  const d: DiagnosticUpload = {
    begin: now,
    binaries: [],
    build: {
      appBuild: serverBuild(),
      appVersion: "server",
      device: "server",
      os: `bun ${Bun.version}`,
    },
    callStacks: [],
    end: now,
    error: failure,
    id: "",
    kind: "server_error",
    truncated: false,
  };
  const id = uuidOf(`${signatureOf(d)} ${now.slice(0, 13)}`);
  try {
    const prevRow = db
      .select({ body: diagnostics.body })
      .from(diagnostics)
      .where(eq(diagnostics.id, id))
      .get();
    const parsed = DiagnosticUpload.safeParse(prevRow?.body);
    const before = parsed.success ? parsed.data : undefined;
    storeDiagnostic(db, {
      ...d,
      begin: before?.begin ?? now,
      error: { ...failure, count: (before?.error?.count ?? 0) + 1 },
      id,
    });
  } catch (stored: unknown) {
    process.stderr.write(`server error not stored: ${String(stored)}\n`);
  }
}
export function reportError(db: Db, what: string, error: unknown) {
  process.stderr.write(`${what}: ${String(error)}\n`);
  storeServerError(db, error, { method: "background", route: what });
}
export function logged(db: Db, what: string, work: () => void) {
  try {
    work();
  } catch (error: unknown) {
    reportError(db, what, error);
  }
}

const uuidOf = (text: string) => {
  const h = sha256Hex(text);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
