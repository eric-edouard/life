import { linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../core/clock";
import { STORAGE_CONTROL_DIR } from "../../core/host-update-dir";
import {
  controlRecord,
  readEncryption,
  type Failure,
} from "../health/storage-encryption";
import { canUseMacStorage } from "../platform/mac-storage";
import { withAdminLock } from "./admin-by-his-word";
import { adminRunProblem } from "./admin-readiness";
import {
  checkAdminPassword,
  passwordProblemOf,
  runAdminCommand,
} from "./run-admin-command";

const refused = { outcome: "refused" as const };
const accepted = { outcome: "accepted" as const };
const request = join(STORAGE_CONTROL_DIR, "request.json");
function publish(
  id: string,
  approval: "phone" | "mac",
  deletion?: { swappedAt: number; hasVoice: boolean }
) {
  mkdirSync(STORAGE_CONTROL_DIR, { recursive: true, mode: 0o700 });
  const temp = join(STORAGE_CONTROL_DIR, `${id}.tmp`);
  writeFileSync(
    temp,
    JSON.stringify({ id, approval, at: realTime(), ...deletion }),
    { flag: "wx", mode: 0o600 }
  );
  try {
    linkSync(temp, request);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function storageMountLineOf(uuid: string) {
  if (!z.guid().safeParse(uuid).success) return undefined;
  return `UUID=${uuid} none apfs rw,noauto,nobrowse`;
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

async function approve(id: string, uuid: string, password: string) {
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
  if (
    (await disk.exited) !== 0 ||
    found !== uuid ||
    approvalVolumeOf(id, controlRecord("conversion")) !== uuid
  )
    return false;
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

export async function changeEncryption(
  approval: "mac" | "phone",
  supplied?: string,
  swap?: number
) {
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
    publish(id, approval, { swappedAt: swap, hasVoice: status.hasVoice });
    const end = performance.now() + 60_000;
    while (performance.now() < end) {
      const result = controlRecord<{ id: string; freedBytes: number }>(
        "deleted"
      );
      if (result?.id === id)
        return { ...accepted, freedBytes: result.freedBytes };
      if (controlRecord<Failure>("conversion-failed")?.id === id)
        return refused;
      await Bun.sleep(200);
    }
    return refused;
  }
  const start = async () => {
    const status = readEncryption();
    if (!("canEncrypt" in status) || status.canEncrypt !== true) return refused;
    if (approval === "phone") {
      if (
        password === undefined ||
        passwordProblemOf(password) !== false ||
        (await adminRunProblem()) !== false
      )
        return refused;
      const check = await checkAdminPassword(password);
      if (check === "refused") return { outcome: "wrongPassword" as const };
      if (check !== "accepted") return refused;
    }
    publish(id, approval);
    const end = performance.now() + 60_000;
    while (performance.now() < end) {
      if (controlRecord<Failure>("conversion-failed")?.id === id)
        return refused;
      const uuid = approvalVolumeOf(id, controlRecord("conversion"));
      if (uuid !== undefined) {
        if (approval === "mac") return accepted;
        return password !== undefined && (await approve(id, uuid, password))
          ? accepted
          : refused;
      }
      await Bun.sleep(150);
    }
    return refused;
  };
  try {
    return approval === "phone" ? await withAdminLock(start) : await start();
  } finally {
    password = undefined;
  }
}
