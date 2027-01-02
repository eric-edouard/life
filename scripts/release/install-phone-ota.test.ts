import { describe, expect, test as it } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  bootstrapJob,
  launchdDomain,
} from "@life/server/src/host/platform/launchd-mac";
import { z } from "zod";

import project from "../../apps/ios/project.yml";
import { withScratchDir } from "../shared/script-cli";
import {
  earlierNotesOf,
  exportOptionsPlist,
  otaInstallLink,
  otaManifestPlist,
  otaTargetsOf,
  parseChanges,
  parseCliArgs,
  parseOtaTarget,
  publishOtaFeed,
  verifyOtaFeed,
} from "./install-phone-ota";
import { retainPhoneBuilds } from "./ota-feeds";
import type { HostReader } from "./ota-host";
import { otaHandlerOf } from "./ota-server";
import {
  checkOtaServerFolder,
  readOtaServerCode,
  servedNameOf,
  swapServerFiles,
} from "./ota-server-folder";

it("otaTargetsOf defines the full Life app targets", () => {
  expect(otaTargetsOf("com.example.life").map((t) => t.bundleId)).toEqual([
    "com.example.life",
    "com.example.life.widgets",
    "com.example.life.notification-service",
    "com.example.life.notification-content",
    "com.example.life.share",
    "com.example.life.login-import",
    "com.example.life.watchkitapp",
    "com.example.life.watchkitapp.widgets",
  ]);
});

it("otaTargetsOf covers every transitive target dependency of Life in project.yml", () => {
  const parsedProject = z
    .object({
      settings: z.object({ base: z.object({ PHONE_BUNDLE_ID: z.string() }) }),
      targets: z.record(
        z.string(),
        z.object({
          dependencies: z
            .array(z.object({ target: z.string().optional() }))
            .optional(),
          settings: z
            .object({
              base: z
                .object({ PRODUCT_BUNDLE_IDENTIFIER: z.string().optional() })
                .optional(),
            })
            .optional(),
          type: z.string().optional(),
        })
      ),
    })
    .parse(project);
  const baseBundleId = parsedProject.settings.base.PHONE_BUNDLE_ID;
  const { targets } = parsedProject;
  const expected = new Set<string>();
  const visit = (name: string) => {
    const spec = targets[name];
    if (!spec) {
      return;
    }
    const rawId = spec.settings?.base?.PRODUCT_BUNDLE_IDENTIFIER;
    // A static framework is linked into its host's binary: no bundle of its own to sign.
    if (
      rawId !== undefined &&
      rawId !== "" &&
      spec.type !== "framework.static"
    ) {
      expected.add(rawId.replace("$(PHONE_BUNDLE_ID)", baseBundleId));
    }
    for (const dep of spec.dependencies ?? []) {
      if (dep.target !== undefined && dep.target !== "") {
        visit(dep.target);
      }
    }
  };
  visit("Life");
  const actual = otaTargetsOf(baseBundleId).map((t) => t.bundleId);
  expect(actual.toSorted()).toEqual([...expected].toSorted());
});

it("parseCliArgs defaults to Release and accepts debug, port and notes overrides", () => {
  const prod = parseCliArgs([]);
  expect(prod.configuration).toBe("Release");
  expect(prod.port).toBe(8445);

  const prodDebug = parseCliArgs([
    "--debug",
    "--port",
    "9000",
    "--notes",
    "test",
  ]);
  expect(prodDebug.configuration).toBe("Debug");
  expect(prodDebug.port).toBe(9000);
  expect(prodDebug.notes).toBe("test");
});

it("exportOptionsPlist targets manual release-testing with sorted multi-profile mapping", () => {
  const xml = exportOptionsPlist({
    profiles: Object.fromEntries([
      ["com.example.life.widgets", "Life Widgets AdHoc"],
      ["com.example.life", "Life AdHoc"],
    ]),
    teamId: "TEAM123456",
  });
  expect(xml).toContain("<string>release-testing</string>");
  expect(xml).toContain("<string>manual</string>");
  expect(xml).toContain("<string>Apple Distribution</string>");
  expect(xml).toContain("<key>com.example.life</key>");
  expect(xml).toContain("<string>Life AdHoc</string>");
  expect(xml).toContain("<key>com.example.life.widgets</key>");
  expect(xml).toContain("<string>Life Widgets AdHoc</string>");
  expect(xml.indexOf("com.example.life</key>")).toBeLessThan(
    xml.indexOf("com.example.life.widgets</key>")
  );
  expect(xml).toContain("<string>TEAM123456</string>");
});

it("otaManifestPlist escapes XML and includes bundle id, version, and ipa url", () => {
  const xml = otaManifestPlist({
    bundleId: "com.example.life",
    ipaUrl: "https://mac.example.test:8445/Life-1.ipa?a=1&b=2",
    title: 'Life <&> "phone\'s"',
    version: "1.0.20261202.0300",
  });
  expect(xml).toContain(
    "<string>Life &lt;&amp;&gt; &quot;phone&#x27;s&quot;</string>"
  );
  expect(xml).toContain("<string>com.example.life</string>");
  expect(xml).toContain("<string>1.0.20261202.0300</string>");
  expect(xml).toContain(
    "<string>https://mac.example.test:8445/Life-1.ipa?a=1&amp;b=2</string>"
  );
});

it("otaInstallLink encodes the manifest URL inside itms-services", () => {
  expect(
    otaInstallLink("https://mac.example.test:8445/manifest.plist?v=123")
  ).toBe(
    "itms-services://?action=download-manifest&url=https%3A%2F%2Fmac.example.test%3A8445%2Fmanifest.plist%3Fv%3D123"
  );
});

it("parseChanges keeps tabs inside a subject", () => {
  expect(
    parseChanges("abc1234\t2026-12-06T10:00:00+07:00\tFix\tthe pad\n\n")
  ).toEqual([
    {
      at: "2026-12-06T10:00:00+07:00",
      sha: "abc1234",
      subject: "Fix\tthe pad",
    },
  ]);
});

const DEFAULT_PORT = 8445;
const statusJson =
  '{"BackendState":"Running","Self":{"DNSName":"my-mac.tailnet.ts.net.","TailscaleIPs":["::1","100.64.0.2"]}}';
const target = parseOtaTarget(statusJson, DEFAULT_PORT);

describe("private phone downloads", () => {
  it("pins the self IP only for the private HTTPS name", () => {
    expect(target).toStrictEqual({
      baseUrl: "https://my-mac.tailnet.ts.net:8445",
      resolve: "my-mac.tailnet.ts.net:8445:100.64.0.2",
    });
    expect(() =>
      parseOtaTarget(statusJson.replace("Running", "Stopped"), DEFAULT_PORT)
    ).toThrow("Stopped");
    expect(() =>
      parseOtaTarget(statusJson.replace("DNSName", "Missing"), DEFAULT_PORT)
    ).toThrow("MagicDNS");
    expect(() =>
      parseOtaTarget(
        statusJson.replace("TailscaleIPs", "Missing"),
        DEFAULT_PORT
      )
    ).toThrow("IPv4");
  });

  it("rejects redirected, stale and incomplete downloads", async () => {
    const build = { build: "1", commit: "abc", bytes: 12 };
    const ok = `${JSON.stringify({ latest: build })}\n200`;
    const manifest = `<string>${target.baseUrl}/Life-1.ipa</string>\n200`;
    await Promise.all(
      [
        ["redirect\n302"],
        ["{}\n200"],
        [ok, "wrong\n200", "Content-Length: 12\n200"],
        [ok, manifest, "Content-Length: 11\n200"],
      ].map(async (responses): Promise<void> => {
        await expect(
          verifyOtaFeed(target, build, () =>
            Promise.resolve(responses.shift() ?? "")
          )
        ).rejects.toThrow();
      })
    );
  });
});

const verifyFixture = async (
  handle: ReturnType<typeof otaHandlerOf>
): Promise<void> => {
  await verifyOtaFeed(
    target,
    { build: "1.2", commit: "abc", bytes: 1000 },
    async (args): Promise<string> => {
      const url = args.at(-1) ?? "";
      if (
        args[args.indexOf("--resolve") + 1] !== target.resolve ||
        args.includes("--insecure") ||
        !url.startsWith(`${target.baseUrl}/`)
      ) {
        throw new Error("Unexpected publication target");
      }
      const headers = new Headers();
      if (args.includes("X-Life-OTA-Probe: 1") && args.includes("--header")) {
        headers.set("X-Life-OTA-Probe", "1");
      }
      const isHead = args.includes("--head");
      const response = await handle(
        new Request(url, { headers, method: isHead ? "HEAD" : "GET" })
      );
      const body = isHead
        ? `Content-Length: ${response.headers.get("content-length")}\r\n`
        : await response.text();
      return `${body}\n${response.status}`;
    }
  );
};

it("otaHandlerOf serves only its routes, logs a whole download, and leaves HEAD unlogged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ota-"));
  writeFileSync(
    join(dir, "manifest.plist"),
    `<string>${target.baseUrl}/Life-1.2.ipa</string>`
  );
  writeFileSync(join(dir, "Life-1.2.ipa"), "x".repeat(1000));
  writeFileSync(
    join(dir, "build.json"),
    JSON.stringify({ build: "1.2", commit: "abc" })
  );
  const eventsPath = join(dir, "events.jsonl");
  const handle = otaHandlerOf({
    eventsPath,
    ipaPrefix: "Life",
    port: 0,
    publicDir: dir,
    title: "Life",
  });
  const get = (path: string, method = "GET") =>
    handle(new Request(`http://127.0.0.1${path}`, { method }));
  expect((await get("/build.json")).status).toBe(404);
  expect((await get("/Other-1.2.ipa")).status).toBe(404);
  expect((await get("/../secret")).status).toBe(404);
  await verifyFixture(handle);
  expect(await Bun.file(eventsPath).exists()).toBe(false);
  const StatusSchema = z.object({
    lastDownload: z.object({ build: z.string() }).nullable().optional(),
    progress: z.unknown(),
  });
  expect(
    StatusSchema.parse(await (await get("/status.json")).json()).progress
  ).toBeNull();
  await get("/manifest.plist", "HEAD");
  await get("/Life-1.2.ipa", "HEAD");
  await (await get("/manifest.plist")).text();
  expect((await (await get("/Life-1.2.ipa")).text()).length).toBe(1000);
  const kinds = readFileSync(eventsPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => z.object({ kind: z.string() }).parse(JSON.parse(line)).kind);
  expect(kinds).toEqual(["asked", "downloading", "downloaded"]);
  const status = StatusSchema.parse(await (await get("/status.json")).json());
  expect(status.lastDownload?.build).toBe("1.2");
  expect(status.progress).toBeNull();
});

it("keeps serving the newest compatible IPA through repeated publishes, rollback and partial host catch-up", async () => {
  await withScratchDir("ota-compatible-", async (dir) => {
    const publicDir = join(dir, "public");
    let host = "a";
    const readHost: HostReader = (required) =>
      Promise.resolve({
        state:
          required === undefined || host === ""
            ? "unknown"
            : required <= host
              ? "compatible"
              : "too_old",
      });
    const handle = otaHandlerOf(
      {
        eventsPath: join(dir, "events.jsonl"),
        ipaPrefix: "Life",
        port: 0,
        publicDir,
        title: "Life",
      },
      undefined,
      undefined,
      readHost
    );
    const get = (path: string) => handle(new Request(target.baseUrl + path));
    const status = async () =>
      z
        .object({
          latest: z.object({ build: z.string() }),
          lastDownload: z.object({ build: z.string() }).nullable(),
          host: z.object({ state: z.string() }),
        })
        .parse(await (await get("/status.json")).json());
    const publish = (build: string, requiredHostCommit: string, fail = false) =>
      publishOtaFeed(
        publicDir,
        async (staged) => {
          await retainPhoneBuilds(
            publicDir,
            staged,
            "Life",
            requiredHostCommit,
            readHost
          );
          const ipa = `Life-${build}.ipa`;
          await Bun.write(join(staged, ipa), build.repeat(1000).slice(0, 1000));
          await Bun.write(
            join(staged, "manifest.plist"),
            `<string>${target.baseUrl}/${ipa}</string>`
          );
          await Bun.write(
            join(staged, "build.json"),
            JSON.stringify({ build, commit: "abc", requiredHostCommit })
          );
        },
        async (restored) => {
          if (fail && !restored) throw new Error("failed check");
          if (build === "1.2" || restored) await verifyFixture(handle);
        }
      );
    await publish("1.0", "a");
    await publish("1.1", "b");
    await publish("1.2", "b");
    expect((await status()).latest.build).toBe("1.0");
    expect((await get("/manifest.plist?v=1.2")).status).toBe(404);
    expect((await get("/Life-1.2.ipa")).status).toBe(404);
    expect(await (await get("/manifest.plist?v=1.0")).text()).toContain(
      "Life-1.0.ipa"
    );
    expect(await (await get("/Life-1.0.ipa")).text()).toStartWith("1.0");
    expect((await status()).lastDownload?.build).toBe("1.0");
    await expect(publish("1.3", "c", true)).rejects.toThrow("OTA_ROLLBACK_OK");
    expect((await status()).latest.build).toBe("1.0");
    host = "";
    await publish("1.4", "c");
    expect((await status()).host.state).toBe("unknown");
    host = "a";
    expect((await status()).latest.build).toBe("1.0");
    host = "b";
    expect((await status()).latest.build).toBe("1.2");
    expect(await (await get("/Life-1.2.ipa")).text()).toStartWith("1.2");
    expect(await (await get("/Life-1.0.ipa")).text()).toStartWith("1.0");
    host = "c";
    expect((await status()).latest.build).toBe("1.4");
  });
});

describe("install-phone-ota 13", () => {
  it("phone-ota-restores-previous-feed: a failed verify restores metadata and the previous IPA", async () => {
    await withScratchDir("ota-publish-", async (dir) => {
      const publicDir = join(dir, "public");
      const write = async (folder: string, version: string) => {
        await Bun.write(join(folder, "build.json"), version);
        await Bun.write(join(folder, `${version}.ipa`), version);
      };
      await publishOtaFeed(
        publicDir,
        (stage) => write(stage, "old"),
        () => Promise.resolve()
      );
      await expect(
        publishOtaFeed(
          publicDir,
          (stage) => write(stage, "new"),
          (isRestored) =>
            isRestored
              ? Promise.resolve()
              : Promise.reject(new Error("verify failed"))
        )
      ).rejects.toThrow("OTA_ROLLBACK_OK");
      expect(await Bun.file(join(publicDir, "build.json")).text()).toBe("old");
      expect(await Bun.file(join(publicDir, "old.ipa")).text()).toBe("old");
      await publishOtaFeed(
        publicDir,
        (stage) => write(stage, "good"),
        () => Promise.resolve()
      );
      expect(
        await Bun.file(join(`${publicDir}.previous`, "old.ipa")).text()
      ).toBe("old");
      const { rm } = await import("node:fs/promises");
      await expect(
        publishOtaFeed(
          publicDir,
          (stage) => write(stage, "failed"),
          async () => {
            await rm(`${publicDir}.previous`, { recursive: true, force: true });
            throw new Error("lost recovery copy");
          }
        )
      ).rejects.toThrow("OTA_RECOVERY_FAILED");
    });
  });
});

describe("install-phone-ota 14", () => {
  it("phone-release-one-way: one delivery entry preserves USB defaults and forwards build arguments", async () => {
    const { phoneDeliveryOf } = await import("./install-phone");
    expect(phoneDeliveryOf(["abc123", "--no-watch"])).toStrictEqual([
      "./install-phone-usb.ts",
      "abc123",
      "--no-watch",
    ]);
    expect(phoneDeliveryOf(["--delivery=ota", "--notes", "new"])).toStrictEqual(
      ["./install-phone-ota.ts", "--notes", "new"]
    );
    expect(phoneDeliveryOf(["--delivery", "testflight"])).toStrictEqual([
      "./testflight.ts",
    ]);
    expect(() => phoneDeliveryOf(["--delivery", "wrong"])).toThrow(
      "delivery must"
    );
  });
});

describe("phone delivery output", () => {
  const adapterFailureCode = 7;
  it("phone-release-forwards-output: install result, diagnostic and exit status reach the caller", async () => {
    const { testWorkspace } = await import("../shared/test-workspace");
    using ws = testWorkspace();
    await Bun.write(
      join(ws.path, "bun"),
      "#!/bin/sh\nprintf 'Install page: https://phone.example.invalid/\\n'\nprintf 'test diagnostic\\n' >&2\nexit 7\n"
    );
    const { chmod } = await import("node:fs/promises");
    await chmod(join(ws.path, "bun"), 0o755);
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "install-phone.ts"),
        "--delivery",
        "ota",
      ],
      {
        env: Object.fromEntries([
          ["HOME", ws.path],
          ["PATH", `${ws.path}:/usr/bin:/bin`],
        ]),
        stdout: "pipe",
        stderr: "pipe",
      }
    );
    const [out, error, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(out).toContain("Install page: https://phone.example.invalid/");
    expect(error).toContain("test diagnostic");
    expect(code).toBe(adapterFailureCode);
  });
});

describe("earlierNotesOf", () => {
  it("keeps the served build's notes ahead of the older ones", () => {
    const served = {
      build: "2",
      builtAt: "",
      bytes: 1,
      changes: [],
      commit: "a",
      earlier: [{ build: "1", notes: "- First" }],
      installUrl: "",
      notes: "- Second",
    };
    expect(earlierNotesOf(served)).toStrictEqual([
      { build: "2", notes: "- Second" },
      { build: "1", notes: "- First" },
    ]);
    expect(earlierNotesOf({ ...served, notes: undefined })).toStrictEqual(
      served.earlier
    );
    expect(earlierNotesOf(undefined)).toStrictEqual([]);
  });
});

describe("the install page's server folder", () => {
  it("holds every local file the server imports, and builds on its own (#3384's missing ota-view.ts)", async () => {
    const code = await readOtaServerCode(import.meta.dir);
    expect([...code.keys()]).toContain("ota-view.ts");
    await withScratchDir("ota-folder-", async (dir) => {
      await Promise.all(
        [...code].map(([name, text]) =>
          Bun.write(join(dir, servedNameOf(name)), text)
        )
      );
      await checkOtaServerFolder(dir);
    });
  });

  it("refuses a folder whose server imports a file it lacks", async () => {
    await withScratchDir("ota-folder-", async (dir) => {
      await Bun.write(
        join(dir, "serve.ts"),
        'import { x } from "./missing";\nconsole.log(x);\n'
      );
      await expect(checkOtaServerFolder(dir)).rejects.toThrow("does not build");
    });
  });

  it("refuses a server import its folder cannot resolve", async () => {
    await withScratchDir("ota-code-", async (dir) => {
      await Bun.write(
        join(dir, "ota-server.ts"),
        'import { a } from "./ota-page";\nconsole.log(a);\n'
      );
      await Bun.write(
        join(dir, "ota-page.ts"),
        'import { b } from "@life/server/src/core/clock";\nexport const a = b;\n'
      );
      await expect(readOtaServerCode(dir)).rejects.toThrow("cannot resolve");
    });
  });
});

/** Swaps a new server with a new import into `dir`; each start answers in turn, and `events` records them. */
const swapIn = (
  dir: string,
  starts: (boolean | Error)[],
  events: string[]
): Promise<void> =>
  swapServerFiles(
    [
      { path: join(dir, "serve.ts"), text: "new server" },
      { path: join(dir, "ota-view.ts"), text: "new import" },
    ],
    [join(dir, "serve.ts")],
    {
      restart: async () => {
        const start = starts.shift() ?? false;
        events.push(
          `start ${await Bun.file(join(dir, "serve.ts"))
            .text()
            .catch(() => "none")}`
        );
        if (start instanceof Error) {
          throw start;
        }
        return start;
      },
      stop: () => {
        events.push("stop");
        return Promise.resolve();
      },
    }
  );

describe("swapping the install page's server", () => {
  it("a new server that answers stays", async () => {
    await withScratchDir("ota-swap-", async (dir) => {
      await Bun.write(join(dir, "serve.ts"), "old server");
      const events: string[] = [];
      await swapIn(dir, [true], events);
      expect(events).toStrictEqual(["start new server"]);
      expect(await Bun.file(join(dir, "ota-view.ts")).text()).toStrictEqual(
        "new import"
      );
    });
  });

  it("a new server with a new import that never answers gives way to the old one, which restarts (no hold)", async () => {
    await withScratchDir("ota-swap-", async (dir) => {
      await Bun.write(join(dir, "serve.ts"), "old server");
      const events: string[] = [];
      const swapped = swapIn(dir, [false, true], events);
      await expect(swapped).rejects.toThrow("the previous one is back");
      await expect(swapped).rejects.not.toThrow("OTA_");
      expect(events).toStrictEqual(["start new server", "start old server"]);
      expect(await Bun.file(join(dir, "serve.ts")).text()).toStrictEqual(
        "old server"
      );
      expect(await Bun.file(join(dir, "ota-view.ts")).exists()).toStrictEqual(
        false
      );
    });
  });
});

describe("swapping the install page's server back", () => {
  it("a restart that throws still brings the old server back and includes the cause", async () => {
    await withScratchDir("ota-swap-", async (dir) => {
      await Bun.write(join(dir, "serve.ts"), "old server");
      const events: string[] = [];
      await expect(
        swapIn(dir, [new Error("Bootstrap failed: 5"), true], events)
      ).rejects.toThrow("the previous one is back (Bootstrap failed: 5)");
      expect(events).toStrictEqual(["start new server", "start old server"]);
    });
  });

  it("holds the releases when the old server cannot come back either, including any recovery restart error", async () => {
    await withScratchDir("ota-swap-", async (dir) => {
      await Bun.write(join(dir, "serve.ts"), "old server");
      await expect(swapIn(dir, [false, false], [])).rejects.toThrow(
        "OTA_RECOVERY_FAILED"
      );
      await expect(
        swapIn(dir, [false, new Error("Bootstrap failed: 125")], [])
      ).rejects.toThrow(
        "OTA_RECOVERY_FAILED: the new install page server did not start, and no previous one answers (Bootstrap failed: 125)"
      );
    });
  });

  it("with no server before, a failed first one is stopped, holds, and reports the restart error", async () => {
    await withScratchDir("ota-swap-", async (dir) => {
      const events: string[] = [];
      await expect(
        swapIn(dir, [new Error("Bootstrap failed: 125")], events)
      ).rejects.toThrow(
        "OTA_RECOVERY_FAILED: the new install page server did not start, and no previous one answers (Bootstrap failed: 125)"
      );
      expect(events).toStrictEqual(["start new server", "stop"]);
      expect(await Bun.file(join(dir, "serve.ts")).exists()).toStrictEqual(
        false
      );
    });
  });

  it("bootstrapJob enables the launchd label before bootstrapping so a disabled service can start", async () => {
    const calls: string[][] = [];
    const domain = launchdDomain();
    await bootstrapJob("com.example.life.ota", "/tmp/ota.plist", (cmd) => {
      calls.push(cmd);
      return Promise.resolve("");
    });
    expect(calls).toStrictEqual([
      ["launchctl", "enable", `${domain}/com.example.life.ota`],
      ["launchctl", "bootstrap", domain, "/tmp/ota.plist"],
    ]);
  });
});

// Regression case (#1734): changing the phone bundle id installs a second app side-by-side and silently loses the
// pendant bond and phone state. Keep the shipped bundle id pinned and refuse OTA feeds that change bundle-identifier.
describe("phone-app-id-in-place", () => {
  it("keeps PHONE_BUNDLE_ID pinned to com.ericedouard.life for in-place upgrades", () => {
    const yml = readFileSync(
      join(import.meta.dir, "../../apps/ios/project.yml"),
      "utf-8"
    );
    expect(
      /^\s*PHONE_BUNDLE_ID:\s*com\.ericedouard\.life\s*$/mu.test(yml)
    ).toBe(true);
  });

  it("refuses to replace an OTA feed with a different bundle-identifier and keeps the previous feed intact", async () => {
    await withScratchDir("ota-bundle-id-", async (dir) => {
      const publicDir = join(dir, "public");
      const manifest = (bundleId: string, version: string) =>
        otaManifestPlist({
          bundleId,
          ipaUrl: "https://phone.example.invalid/Life.ipa",
          title: "Life",
          version,
        });
      await publishOtaFeed(
        publicDir,
        async (staged) => {
          await Bun.write(
            join(staged, "manifest.plist"),
            manifest("com.ericedouard.life", "1")
          );
        },
        async () => {}
      );
      // Same bundle-identifier: in-place upgrade succeeds.
      await publishOtaFeed(
        publicDir,
        async (staged) => {
          await Bun.write(
            join(staged, "manifest.plist"),
            manifest("com.ericedouard.life", "2")
          );
        },
        async () => {}
      );
      expect(
        await Bun.file(join(publicDir, "manifest.plist")).text()
      ).toContain("<string>2</string>");
      // Different bundle-identifier: refused before swap, previous feed stays untouched.
      await expect(
        publishOtaFeed(
          publicDir,
          async (staged) => {
            await Bun.write(
              join(staged, "manifest.plist"),
              manifest("com.ericedouard.life2", "3")
            );
          },
          async () => {}
        )
      ).rejects.toThrow("OTA_BUNDLE_ID_CHANGED");
      const kept = await Bun.file(join(publicDir, "manifest.plist")).text();
      expect(kept).toContain("<string>com.ericedouard.life</string>");
      expect(kept).toContain("<string>2</string>");
    });
  });
});
