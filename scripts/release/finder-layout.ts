import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { MIN } from "@life/server/src/core/clock";
import { cachedDownload } from "@life/server/src/core/pinned";
import { execOk } from "@life/server/src/core/proc";

const wheels = [
  {
    sha256: "6d8ae662921846c96b03c244a92aab19a5b4fb3d9cada118fc83cace9250f049",
    url: "https://files.pythonhosted.org/packages/48/9d/ced6d5b2d74d6b30e8afbb384fe7425e521ce963053a72984865aa6a326c/ds_store-1.3.4-py3-none-any.whl",
  },
  {
    sha256: "c20f95f75d7f966dd8ea2f84c317d4ff4abee0db9cc8a13b454891c15aa04226",
    url: "https://files.pythonhosted.org/packages/ef/5f/27dfff0e5ae012b4ddcf9db0357f64d51213b881dcef7d9acdedbf5ba42b/mac_alias-2.2.4-py3-none-any.whl",
  },
];

export async function stageFinderArt(stage: string) {
  const hidden = join(stage, ".background");
  await mkdir(hidden);
  await copyFile(
    join(import.meta.dir, "installer.tiff"),
    join(hidden, "installer.tiff")
  );
  // Reserve space for Finder metadata even on tightly sized images.
  await writeFile(join(stage, ".layout-space"), Buffer.alloc(4 * 1024 * 1024));
}

export async function finderLayout(mode: "write" | "check", mount: string) {
  const cache = join(homedir(), "Library/Caches/app.life.build");
  const paths = await Promise.all(
    wheels.map((pin) => cachedDownload(pin, cache))
  );
  await execOk(
    [
      "python3",
      "-I",
      "-S",
      join(import.meta.dir, "finder-layout.py"),
      mode,
      mount,
      ...paths,
    ],
    {
      env: { PATH: process.env.PATH },
      timeout: MIN,
    }
  );
}
