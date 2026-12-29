import { expect, test } from "bun:test";
import { realpathSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac, WINDOWS } from "../../core/platform";
import { readMacVolumes } from "./storage-mac";
import {
  protectionStatusOf,
  readStorageProtection,
} from "./storage-protection";
import { readWindowsVolumes } from "./storage-windows";

const reply = (stdout: string, timedOut = false) =>
  Promise.resolve({
    code: 0,
    killed: null,
    stderr: "",
    stdout,
    timedOut,
  });
const mounts = "/dev/disk1 on / (apfs, local)";

test("no inspection below remote mounts, automounts or links", async () => {
  const visited: string[] = [];
  const table = [
    mounts,
    "server on /Volumes/Share (smbfs, nodev)",
    "map on /System/Volumes/Data/home (autofs, automounted)",
  ].join("\n");
  const states = await readMacVolumes(
    [
      "/volumes/share/private",
      "/home/user",
      "/link/remote",
      "/dir/../home",
      "//network",
    ],
    () => reply(table),
    (path) => {
      visited.push(path);
      return Promise.resolve(false);
    }
  );
  expect(visited).toEqual(["/link"]);
  expect(states).toEqual(Array.from({ length: 5 }, () => "unknown"));
});

test("Mac checks the actual device once and requires matching encryption evidence", async () => {
  const devices: string[] = [];
  const states = await readMacVolumes(
    ["/a", "/a/sub", "/b", "/c", "/d", "/e"],
    (args, options) => {
      switch (args[0] ?? "") {
        case "/sbin/mount":
          return reply(mounts);
        case "/bin/df":
          return reply(
            `Filesystem\n/dev/disk${"abcde".indexOf(options?.cwd?.[1] ?? "") + 1} 0`
          );
        case "/usr/sbin/diskutil": {
          const device = args.at(-1)?.slice(5) ?? "";
          devices.push(device);
          return reply(
            JSON.stringify({
              DeviceIdentifier: device === "disk3" ? "disk1" : device,
              FileVault: device !== "disk2",
              EncryptionThisVolumeProper: device !== "disk4",
            }),
            device === "disk5"
          );
        }
        default:
          return reply(options?.stdin ?? "");
      }
    },
    () => Promise.resolve(true)
  );
  expect(devices).toHaveLength(5);
  expect(states).toEqual([
    "protected",
    "protected",
    "off",
    "unknown",
    "unknown",
    "unavailable",
  ]);
  expect(protectionStatusOf(states)).toBe("mixed");
});

test("BitLocker requires complete active protection and carries paths only on stdin", async () => {
  const evidence = [
    ["FullyEncrypted", "On"],
    ["FullyEncrypted", "Off"],
    ["FullyDecrypted", "Off"],
    ["EncryptionPaused", "On"],
    ["FullyEncrypted", "Unknown"],
  ].map(([volume, protection]) => ({ volume, protection }));
  const paths = evidence.map((_, i) => `C:\\private-地点-${i}`);
  const states = await readWindowsVolumes(paths, (args, options) => {
    expect(args.join(" ")).not.toContain("private-");
    expect(Buffer.from(options?.stdin ?? "", "base64").toString()).toBe(
      JSON.stringify(paths)
    );
    return reply(JSON.stringify(evidence));
  });
  expect(states).toEqual([
    "protected",
    "suspended",
    "off",
    "partial",
    "unknown",
  ]);
  expect(await readWindowsVolumes(paths, () => reply("invalid"))).toEqual(
    paths.map(() => "unavailable")
  );
  expect(await readWindowsVolumes(paths, () => reply("[]"))).toEqual(
    paths.map(() => "unknown")
  );
  expect(await readWindowsVolumes(paths, () => reply("", true))).toEqual(
    paths.map(() => "unavailable")
  );
});

test.skipIf(!isMac)(
  "Mac temp matches its volume while links inside it remain unknown",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "disk-test-"));
    const link = join(root, "link");
    try {
      symlinkSync(tmpdir(), link);
      const [temp, direct, nested] = await readMacVolumes([
        tmpdir(),
        realpathSync(tmpdir()),
        link,
      ]);
      expect(temp).toBe(direct);
      expect(nested).toBe("unknown");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  15000
);

test.skipIf(!WINDOWS)(
  "native PowerShell rejects network paths and junctions",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "volume-test-"));
    const link = join(root, "link");
    try {
      symlinkSync(tmpdir(), link, "junction");
      expect(
        await readWindowsVolumes(["\\\\invalid\\share", join(link, "missing")])
      ).toEqual(["unknown", "unknown"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  15000
);

test("unresolved locations prevent all-clear and results omit native details", async () => {
  expect(protectionStatusOf(["protected", "unknown"])).toBe("unknown");
  expect(protectionStatusOf(["protected", "unavailable"])).toBe("unknown");
  expect(protectionStatusOf(["unavailable"])).toBe("unavailable");
  expect(protectionStatusOf(["protected", "protected"])).toBe("protected");
  const result = await readStorageProtection("private-fixture");
  expect(result.locations).toHaveProperty(
    "staging",
    expect.stringMatching(/^(unknown|unavailable)$/u)
  );
  expect(JSON.stringify(result)).not.toMatch(/private-fixture|[/\\]|disk\d/u);
}, 15000);
