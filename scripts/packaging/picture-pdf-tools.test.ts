import { expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stageWindowsImageMagick } from "./picture-pdf-tools";

// Packaging itself runs the real programs (`checkPicturesAndPdfs`), on each system.

test("Windows gets magick.exe alone, with Life's policy in place of its makers' and its licence, and fails without it", async () => {
  const app = await mkdtemp(join(tmpdir(), "life-win-magick-"));
  const unpackOf =
    (files: string[]) =>
    async (_pin: unknown, dest: string): Promise<void> => {
      await mkdir(dest, { recursive: true });
      for (const file of [...files, "LICENSE.txt", "NOTICE.txt"]) {
        await writeFile(join(dest, file), "theirs");
      }
    };
  try {
    await stageWindowsImageMagick(
      app,
      unpackOf(["magick.exe", "convert.exe", "colors.xml", "policy.xml"])
    );
    const dest = join(app, "tools", "imagemagick");
    expect((await readdir(dest)).toSorted()).toEqual([
      "colors.xml",
      "magick.exe",
      "policy.xml",
    ]);
    expect(await readFile(join(dest, "policy.xml"), "utf8")).toContain(
      '<policy domain="coder" rights="none" pattern="*"/>'
    );
    expect((await readdir(join(app, "licenses"))).toSorted()).toEqual([
      "imagemagick-LICENSE.txt",
      "imagemagick-NOTICE.txt",
    ]);
    const broken = join(app, "broken");
    await expect(stageWindowsImageMagick(broken, unpackOf([]))).rejects.toThrow(
      "no magick.exe"
    );
    expect(await readdir(broken)).not.toContain(".imagemagick-staging");
  } finally {
    await rm(app, { force: true, recursive: true });
  }
});
