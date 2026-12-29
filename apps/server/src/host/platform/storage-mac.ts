import { lstat, readlink } from "node:fs/promises";

import { z } from "zod";

import { exec } from "../../core/proc";

const DEVICE = /^\/dev\/disk\d+(?:s\d+)*$/u;
const Disk = z.object({
  DeviceIdentifier: z.string(),
  EncryptionThisVolumeProper: z.boolean(),
  FileVault: z.boolean(),
});

/** Refuse network and automount paths before walking them, including the Data volume's other spelling. */
function isLocalRoot(path: string, mounts: string) {
  if (!path.startsWith("/") || path.startsWith("//") || /[\r\n]/u.test(path))
    return false;
  const canonical = (p: string) => p.normalize("NFD").toLowerCase();
  if (
    path.includes("//") ||
    path.split("/").some((part) => part === "." || part === "..")
  )
    return false;
  const aliases = [path, `/System/Volumes/Data${path}`].map(canonical);
  let local = false;
  for (const line of mounts.trim().split("\n")) {
    const match = /^(.*) on (\/.*) \(([^,()]+)(?:,.*)?\)$/u.exec(line);
    if (!match) return false;
    const [, device, mount, kind] = match;
    if (mount === undefined || device === undefined) return false;
    if (
      mount === "/" ||
      aliases.some(
        (p) => p === canonical(mount) || p.startsWith(`${canonical(mount)}/`)
      )
    ) {
      if (kind !== "apfs" || !DEVICE.test(device)) return false;
      local = true;
    }
  }
  return local;
}

export async function readMacVolumes(
  paths: string[],
  run = exec,
  directory = async (path: string) => (await lstat(path)).isDirectory()
) {
  const timeout = 2000;
  const table = await run(["/sbin/mount"], { timeout });
  const disks = new Map<string, Promise<string>>();
  const readDisk = async (device: string) => {
    const info = await run(["/usr/sbin/diskutil", "info", "-plist", device], {
      timeout,
    });
    if (info.code !== 0 || info.timedOut) return "unavailable";
    const json = await run(
      ["/usr/bin/plutil", "-convert", "json", "-o", "-", "-"],
      { stdin: info.stdout, timeout }
    );
    if (json.code !== 0 || json.timedOut) return "unavailable";
    const disk = Disk.safeParse(JSON.parse(json.stdout));
    if (!disk.success || `/dev/${disk.data.DeviceIdentifier}` !== device)
      return "unknown";
    if (!disk.data.FileVault) return "off";
    return disk.data.EncryptionThisVolumeProper ? "protected" : "unknown";
  };
  return await Promise.all(
    paths.map(async (original) => {
      try {
        if (table.code !== 0 || table.timedOut) return "unavailable";
        if (!isLocalRoot(original, table.stdout)) return "unknown";
        // Only macOS's two standard root links, after verifying the exact target.
        const root = /^\/(?:var|tmp)(?=\/|$)/u.exec(original)?.[0];
        let path = original;
        if (root !== undefined) {
          if ((await readlink(root)) !== `private${root}`) return "unknown";
          path = `/private${original}`;
          if (!isLocalRoot(path, table.stdout)) return "unknown";
        }
        let prefix = "";
        for (const part of path.split("/").filter(Boolean)) {
          prefix += `/${part}`;
          if (!(await directory(prefix))) return "unknown";
        }
        const df = await run(["/bin/df", "-P", "."], { cwd: path, timeout });
        if (df.code !== 0 || df.timedOut) return "unavailable";
        const device = df.stdout.split("\n")[1]?.split(/\s/u)[0];
        if (device === undefined || !DEVICE.test(device)) return "unknown";
        const pending = disks.get(device) ?? readDisk(device);
        disks.set(device, pending);
        return await pending;
      } catch {
        return "unavailable";
      }
    })
  );
}
