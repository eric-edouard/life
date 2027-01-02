import { describe, expect, it } from "bun:test";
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

import { packTar } from "modern-tar";
import { z } from "zod";

import { writeJson } from "../../../core/files";
import { codexHostName, targetTripleOf } from "./codex-binary";
import {
  installCodex,
  managedModelOf,
  removeManagedCodex,
  resolveManagedCodex,
} from "./codex-component";
import {
  downloadCodex,
  extractCodexFiles,
  latestCodexVersion,
  unpackCodex,
} from "./codex-package";
import { takeCodexUse } from "./codex-use";

const temporary = async (): Promise<{
  root: string;
  [Symbol.asyncDispose]: () => Promise<void>;
}> => {
  const root = await mkdtemp(join(tmpdir(), "life-component-"));
  return {
    root,
    [Symbol.asyncDispose]: () => rm(root, { force: true, recursive: true }),
  };
};
const version = "1.2.3";
const tag = `${version}-${process.platform}-${process.arch}`;
const tarball = `https://registry.npmjs.org/@openai/codex/-/codex-${tag}.tgz`;
const metadata = (data: Buffer, url = tarball): Response =>
  Response.json({
    name: "@openai/codex",
    version: tag,
    dist: {
      integrity: `sha512-${new Bun.CryptoHasher("sha512").update(data).digest("base64")}`,
      tarball: url,
    },
  });
const archive = async (
  root: string
): Promise<{
  dest: string;
  data: Buffer;
  target: { exe: string };
  file: string;
}> => {
  const target = targetTripleOf(process.platform, process.arch);
  if (!target) {
    throw new Error("Unsupported test target");
  }
  const file = join(root, "fixture.tgz");
  await Bun.Archive.write(
    file,
    {
      [`package/vendor/${target.triple}/bin/${target.exe}`]: "fixture",
      [`package/vendor/${target.triple}/bin/${codexHostName(process.platform)}`]:
        "host",
      "package/postinstall": "ignored",
    },
    { compress: "gzip" }
  );
  const data = await readFile(file);
  const dest = join(root, "dest");
  await mkdir(dest);
  return { dest, data, target, file };
};
describe("codex package", () => {
  it("codex-managed-install: extract only the two native files", async () => {
    if (!targetTripleOf(process.platform, process.arch)) {
      return;
    }
    await using dir = await temporary();
    const { root } = dir;
    const { dest, data, target, file } = await archive(root);
    const path = await downloadCodex(dest, version, (url, options) => {
      expect(options.credentials).toBe("omit");
      expect(options.redirect).toBe("error");
      expect(options.headers).toBeUndefined();
      expect(new URL(url).origin).toBe("https://registry.npmjs.org");
      return Promise.resolve(
        url === tarball ? new Response(new Uint8Array(data)) : metadata(data)
      );
    });
    expect(await readFile(path, "utf8")).toBe("fixture");
    const host = codexHostName(process.platform);
    expect(await readFile(join(dest, host), "utf8")).toBe("host");
    expect(new Set(await readdir(dest))).toStrictEqual(
      new Set([target.exe, host, "package.tgz"])
    );
    await expect(
      unpackCodex(
        file,
        root,
        "darwin",
        process.arch === "arm64" ? "x64" : "arm64"
      )
    ).rejects.toThrow("does not contain");
  });
});
describe("codex metadata", () => {
  it("codex-managed-install rejects redirects, wrong package identities, prereleases and damaged downloads", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const bytes = Buffer.from("not a release");
    await expect(
      latestCodexVersion(() =>
        Promise.resolve(
          Response.json({ name: "@openai/codex", version: "0.2.0-beta" })
        )
      )
    ).rejects.toThrow();
    await expect(
      latestCodexVersion(() => Promise.resolve(Response.redirect(tarball)))
    ).rejects.toThrow();
    await expect(
      downloadCodex(root, version, () =>
        Promise.resolve(metadata(bytes, `${tarball}?secret`))
      )
    ).rejects.toThrow("identity");
    await expect(
      downloadCodex(root, version, (url) =>
        Promise.resolve(
          url === tarball ? new Response("other") : metadata(bytes)
        )
      )
    ).rejects.toThrow("integrity");
  });
});
const SHA_LENGTH = 64;
const digest = "b".repeat(SHA_LENGTH);
type Options = NonNullable<Parameters<typeof installCodex>[1]>;
const fixture = async (
  root: string
): Promise<{ options: Options; path: string }> => {
  const path = join(root, "versions", digest, "codex");
  await mkdir(join(root, "versions", digest), { recursive: true, mode: 0o700 });
  const identity = {
    path,
    sha256: digest,
    ino: 1,
    dev: 2,
    ctimeMs: 3,
    mtimeMs: 4,
    size: 5,
  };
  const binary = { identity, sourcePath: "fixture", stagedPath: path };
  const options: Options = {
    confirm: () => Promise.resolve(binary),
    root,
    latest: () => Promise.resolve(version),
    download: () => Promise.resolve("fixture"),
    stage: async (
      _: string,
      folder: string
    ): ReturnType<NonNullable<Options["stage"]>> => {
      const dir = join(folder, digest);
      await mkdir(dir, { mode: 0o700 });
      await writeFile(join(dir, "codex"), "candidate");
      await writeFile(join(dir, "codex-code-mode-host"), "host");
      return { ...binary, stagedPath: join(dir, "codex"), hostSha256: digest };
    },
    check: () => Promise.resolve(),
    idle: () => Promise.resolve(),
  };
  return { options, path };
};
describe("codex activation", () => {
  it("codex-managed-install: absent component stays offline, rejected candidates preserve state and removal preserves login", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const { options } = await fixture(root);
    expect(await installCodex("daily", { root, latest: offline })).toBe("");
    expect((await resolveManagedCodex(root)).ok).toBe(false);
    await mkdir(join(root, ".download-interrupted"));
    await installCodex("install", options);
    expect(
      (await readdir(root)).filter((name) => name.startsWith(".download-"))
    ).toStrictEqual([]);
    expect(await installCodex("daily", { root, latest: offline })).toBe(
      version
    );
  });
  it("refuses corruption and retains the login on removal", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const { options, path } = await fixture(root);
    await writeFile(join(root, "auth.json"), "unrelated login");
    await installCodex("install", options);
    await writeFile(path, "corrupt");
    expect(await resolveManagedCodex(root)).toMatchObject({
      ok: false,
      kind: "untrusted_cli",
    });
    await removeManagedCodex(root);
    expect((await readdir(root)).sort()).toStrictEqual([
      "auth.json",
      "removed.json",
    ]);
  });
});
const offline = (): Promise<never> => Promise.reject(new Error("offline"));
describe("codex same-version repair", () => {
  it("repairs only a selected incomplete pair on startup without asking for the latest version", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const { options, path } = await fixture(root);
    const startup = { ...options, latest: offline };
    expect(await installCodex("startup", startup)).toBe("");
    const manifest = join(root, "active.json");
    writeJson(manifest, {
      active: { version, sha256: digest },
      checkedAt: Number.MAX_SAFE_INTEGER,
      blocked: version,
      model: "chosen-model",
    });
    expect(await installCodex("startup", startup)).toBe(version);
    expect(JSON.parse(await readFile(manifest, "utf8"))).toMatchObject({
      active: { version, sha256: digest, hostSha256: digest },
      model: "chosen-model",
    });
    expect(await readFile(`${path}-code-mode-host`, "utf8")).toBe("host");
    expect(
      await installCodex("startup", { ...startup, download: offline })
    ).toBe(version);
  });
  it("restores the selected directory and model if confirming a same-version repair fails", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const { options, path } = await fixture(root);
    const selected = {
      active: { version, sha256: digest },
      model: "chosen-model",
    };
    writeJson(join(root, "active.json"), selected);
    await writeFile(path, "original");
    await expect(
      installCodex("install", { ...options, confirm: offline })
    ).rejects.toThrow("offline");
    expect(await readFile(path, "utf8")).toBe("original");
    expect(
      JSON.parse(await readFile(join(root, "active.json"), "utf8"))
    ).toStrictEqual(selected);
    await installCodex("install", options);
    expect(await readFile(path, "utf8")).toBe("candidate");
    expect(await readFile(`${path}-code-mode-host`, "utf8")).toBe("host");
    expect(managedModelOf(root)).toBe("chosen-model");
  });
});
describe("codex recovery", () => {
  it("preserves selection on failed or busy updates", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const { options } = await fixture(root);
    const state = join(root, "active.json");
    await installCodex("install", options);
    await expect(
      installCodex("update", { ...options, latest: offline })
    ).rejects.toThrow("offline");
    await expect(
      installCodex("update", {
        ...options,
        latest: () => Promise.resolve("2.0.0"),
        check: offline,
      })
    ).rejects.toThrow("offline");
    expect(JSON.parse(await readFile(state, "utf8"))).toMatchObject({
      active: { version },
      blocked: "2.0.0",
    });
    await expect(
      installCodex("update", { ...options, idle: offline })
    ).rejects.toThrow("offline");
    expect(
      z
        .object({ active: z.object({ version: z.string() }) })
        .parse(JSON.parse(await readFile(state, "utf8"))).active.version
    ).toBe(version);
  });
  it("codex-managed-install: competing daily checks serialize and a crash leaves the previous version selected", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const { options } = await fixture(root);
    const active = { version, sha256: digest };
    writeJson(join(root, "active.json"), { active });
    let checks = 0;
    const daily = (): Promise<string> =>
      installCodex("daily", {
        ...options,
        latest: () => {
          checks += 1;
          return Promise.reject(new Error("interrupted"));
        },
      });
    await Promise.allSettled([daily(), daily()]);
    expect(checks).toBe(1);
    expect(
      z
        .object({ active: z.unknown() })
        .parse(JSON.parse(await readFile(join(root, "active.json"), "utf8")))
        .active
    ).toStrictEqual(active);
  });
});

describe("codex leases", () => {
  it("defers an update and removal until both callers exit", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const { options } = await fixture(root);
    await installCodex("install", options);
    const [a, b] = await Promise.all([takeCodexUse(root), takeCodexUse(root)]);
    await expect(installCodex("update", options)).rejects.toThrow("in use");
    a();
    await expect(removeManagedCodex(root)).rejects.toThrow("in use");
    b();
    await expect(removeManagedCodex(root)).resolves.toBeUndefined();
  });
});

describe("codex archive bounds", () => {
  // Regression case: windows-codex-unpack-stall. Under Bun, modern-tar's web decoder stopped pulling an entry's body
  // once it held its input back: executables after other entries, read in large gzip chunks (Bun 1.5 on Windows), left
  // `sign-in codex update` waiting forever in its download stage.
  it("unpacks executables read in large gzip chunks without stalling", async () => {
    await using dir = await temporary();
    const file = join(dir.root, "fixture.tgz");
    const random = (size: number): Uint8Array => {
      const bytes = new Uint8Array(size);
      for (let at = 0; at < size; at += 65_536) {
        crypto.getRandomValues(bytes.subarray(at, at + 65_536));
      }
      return bytes;
    };
    const exe = random(4 * 1_048_576);
    await Bun.Archive.write(
      file,
      {
        ...Object.fromEntries(
          Array.from({ length: 30 }, (_, i) => [
            `package/vendor/other-${i}.dll`,
            random(300_000),
          ])
        ),
        "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe": exe,
        "package/vendor/x86_64-pc-windows-msvc/bin/codex-code-mode-host.exe":
          exe,
      },
      { compress: "gzip" }
    );
    const gzipped = await Bun.file(file).bytes();
    const chunk = 1_048_576;
    let at = 0;
    const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (at >= gzipped.length) {
          controller.close();
          return;
        }
        controller.enqueue(gzipped.slice(at, at + chunk));
        at += chunk;
      },
    });
    await extractCodexFiles(
      input,
      dir.root,
      new Map([
        ["package/vendor/x86_64-pc-windows-msvc/bin/codex.exe", "codex.exe"],
        [
          "package/vendor/x86_64-pc-windows-msvc/bin/codex-code-mode-host.exe",
          "codex-code-mode-host.exe",
        ],
      ])
    );
    for (const name of ["codex.exe", "codex-code-mode-host.exe"]) {
      expect(await readFile(join(dir.root, name))).toStrictEqual(
        Buffer.from(exe)
      );
    }
  }, 15_000);
  it.each(["codex", "codex-code-mode-host"])(
    "refuses a package containing only %s",
    async (name) => {
      await using dir = await temporary();
      const file = join(dir.root, "fixture.tgz");
      await Bun.Archive.write(
        file,
        {
          [`package/vendor/aarch64-apple-darwin/bin/${name}`]: "fixture",
        },
        { compress: "gzip" }
      );
      await expect(
        unpackCodex(file, dir.root, "darwin", "arm64")
      ).rejects.toThrow("both executables");
    }
  );
  it.each(["package/../outside", "package/symlink"])(
    "rejects an unsafe archive entry %s",
    async (name) => {
      await using dir = await temporary();
      const file = join(dir.root, "fixture.tgz");
      const header = name.endsWith("symlink")
        ? { name, type: "symlink" as const, linkname: "../other", size: 0 }
        : { name, type: "file" as const, size: 0 };
      const data = await packTar([{ header }]);
      await Bun.write(
        file,
        new Response(
          new Blob([data]).stream().pipeThrough(new CompressionStream("gzip"))
        )
      );
      await expect(
        unpackCodex(file, dir.root, "darwin", "arm64")
      ).rejects.toThrow("Unsafe Codex archive");
    }
  );
});
describe("codex selection", () => {
  it("does not publish an unreadable first installation", async () => {
    await using dir = await temporary();
    const { options } = await fixture(dir.root);
    await expect(
      installCodex("install", { ...options, confirm: offline })
    ).rejects.toThrow("offline");
    expect(await resolveManagedCodex(dir.root)).toMatchObject({
      ok: false,
      kind: "missing_cli",
    });
  });
  it("keeps the chosen model through removal and reinstall", async () => {
    await using dir = await temporary();
    const { root } = dir;
    const model = "chosen-model";
    writeJson(join(root, "active.json"), {
      active: { version, sha256: digest },
      model,
    });
    await removeManagedCodex(root);
    expect(await installCodex("daily", { root, latest: offline })).toBe("");
    const { options } = await fixture(root);
    await installCodex("install", options);
    expect(managedModelOf(root)).toBe(model);
  });
});
