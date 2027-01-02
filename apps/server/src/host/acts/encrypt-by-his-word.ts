import { linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../core/clock";
import { readJson } from "../../core/files";
import { STORAGE_CONTROL_DIR } from "../../core/host-update-dir";
import { controlRecord, readEncryption } from "../health/storage-encryption";
import type { Failure } from "../health/storage-encryption";
import { canUseMacStorage, storageMountLineOf } from "../platform/mac-storage";
import { withAdminLock } from "./admin-by-his-word";
import { adminRunProblem } from "./admin-readiness";
import {
  checkAdminPassword,
  passwordProblemOf,
  runAdminCommand,
} from "./run-admin-command";

const refused = { outcome: "refused" as const };
const accepted = { outcome: "accepted" as const };
/** What the Mac's own refusal of a tap is to the app that asked: only an update in the way is said apart. */
export const encryptionRefusalOf = (
  id: string,
  failure: Failure | undefined,
  otherwise: "refused" | "reported"
) =>
  failure?.id === id
    ? { outcome: failure.why === "busy" ? ("busy" as const) : otherwise }
    : undefined;
const lifetime = 60_000;
const tap = z
  .object({
    id: z.guid(),
    at: z.number().int(),
    swappedAt: z.number().positive().optional(),
    hasVoice: z.boolean().optional(),
  })
  .refine(
    (value) =>
      (value.swappedAt === undefined) === (value.hasVoice === undefined)
  );

export async function withStorageRequest<T>(
  dir: string,
  value: z.infer<typeof tap>,
  answer: () => Promise<T | undefined>,
  timeout = lifetime
) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const request = join(dir, "request.json");
  const existing = () => tap.safeParse(readJson<unknown>(request)).data;
  const previous = existing();
  if (
    !previous ||
    previous.at < value.at - lifetime ||
    previous.at > value.at + 5000
  )
    rmSync(request, { force: true });
  const temp = join(dir, `${value.id}.tmp`);
  writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
  try {
    linkSync(temp, request);
  } finally {
    rmSync(temp, { force: true });
  }
  try {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      const result = await answer();
      if (result !== undefined) return result;
      await Bun.sleep(150);
    }
    return refused;
  } finally {
    if (existing()?.id === value.id) rmSync(request, { force: true });
  }
}

const preparing = z.object({
  id: z.guid(),
  step: z.literal(0),
  uuid: z.guid(),
});

export function approvalVolumeOf(id: string, record: unknown) {
  const journal = preparing.safeParse(record).data;
  return journal?.id === id ? journal.uuid : undefined;
}

/** `isStill`: the volume is the one this tap is for, asked again once macOS has confirmed it. */
async function approve(uuid: string, password: string, isStill: () => boolean) {
  const line = storageMountLineOf(uuid);
  if (line === undefined) return false;
  const disk = Bun.spawn(["/usr/sbin/diskutil", "info", "-plist", uuid], {
    stdout: "pipe",
    stderr: "ignore",
    timeout: 5000,
  });
  const plist = await new Response(disk.stdout).text();
  const found = /<key>VolumeUUID<\/key>\s*<string>([^<]+)<\/string>/u.exec(
    plist
  )?.[1];
  if ((await disk.exited) !== 0 || found !== uuid || !isStill()) return false;
  const script = `/usr/bin/grep -Fxq '${line}' /etc/fstab && exit 0
[ -s /etc/fstab ] && [ -n "$(/usr/bin/tail -c1 /etc/fstab)" ] && echo >> /etc/fstab
echo '${line}' >> /etc/fstab`;
  return (
    (
      await runAdminCommand(["/bin/sh", "-c", script], password, {
        commandTimeoutMs: 20_000,
      })
    ).result === "done"
  );
}

export async function changeEncryption(supplied?: string, swap?: number) {
  if (!canUseMacStorage()) return refused;
  let password = supplied;
  const id = crypto.randomUUID();
  if (swap !== undefined) {
    const status = readEncryption();
    if (
      !("swappedAt" in status) ||
      !status.canDelete ||
      status.swappedAt !== swap ||
      status.hasVoice === undefined
    )
      return refused;
    return await withStorageRequest(
      STORAGE_CONTROL_DIR,
      {
        id,
        at: realTime(),
        swappedAt: swap,
        hasVoice: status.hasVoice,
      },
      () => {
        const result = controlRecord<{ id: string; freedBytes: number }>(
          "deleted"
        );
        return Promise.resolve(
          result?.id === id
            ? { ...accepted, freedBytes: result.freedBytes }
            : encryptionRefusalOf(
                id,
                controlRecord<Failure>("conversion-failed"),
                "refused"
              )
        );
      }
    );
  }
  const start = async () => {
    const status = readEncryption();
    // Encrypted already, as a new install is: only the line that stops macOS asking is missing.
    const open = () => controlRecord<{ uuid: string }>("volume")?.uuid;
    const encrypted =
      "asksAtRestart" in status && status.asksAtRestart === true
        ? open()
        : undefined;
    if (
      encrypted === undefined &&
      (!("canEncrypt" in status) || status.canEncrypt !== true)
    )
      return refused;
    if (
      password === undefined ||
      passwordProblemOf(password) !== false ||
      (await adminRunProblem()) !== false
    )
      return refused;
    const check = await checkAdminPassword(password);
    if (check === "refused") return { outcome: "wrongPassword" as const };
    if (check !== "accepted") return refused;
    if (encrypted !== undefined)
      return (await approve(encrypted, password, () => open() === encrypted))
        ? accepted
        : refused;
    return await withStorageRequest(
      STORAGE_CONTROL_DIR,
      { id, at: realTime() },
      async () => {
        const failed = encryptionRefusalOf(
          id,
          controlRecord<Failure>("conversion-failed"),
          "reported"
        );
        if (failed) return failed;
        const uuid = approvalVolumeOf(id, controlRecord("conversion"));
        if (uuid !== undefined) {
          // Without Full Disk Access macOS also asks on this computer: the Mac records that nobody answered.
          return password !== undefined &&
            (await approve(
              uuid,
              password,
              () => approvalVolumeOf(id, controlRecord("conversion")) === uuid
            ))
            ? accepted
            : { outcome: "reported" as const };
        }
        return undefined;
      }
    );
  };
  try {
    return await withAdminLock(start);
  } finally {
    password = undefined;
  }
}
