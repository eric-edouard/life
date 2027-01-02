import { describe, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";

import type { EmbeddedT3Pin } from "./embedded-t3-pin";
import {
  archiveKindProblems,
  archiveProblems,
  buildHostOf,
  EMBEDDED_T3_PIN,
  patchProblems,
  pinProblems,
  refuseUnlessDigest,
  treeDigestOf,
  upstreamProblems,
} from "./embedded-t3-pin";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const pinWith = (change: Partial<EmbeddedT3Pin>): EmbeddedT3Pin => ({
  ...EMBEDDED_T3_PIN,
  ...change,
});

describe("the pin", () => {
  test("the shipped pin passes its own checks, with Life's patches", () => {
    expect(pinProblems(EMBEDDED_T3_PIN)).toEqual([]);
    expect(EMBEDDED_T3_PIN.patches.map((p) => p.file)).toEqual([
      "0003-host-thread-instructions.patch",
      "0004-tool-hooks.patch",
      "0005-pi-host-parity.patch",
      "0006-personal-config-off.patch",
      "0007-add-provider-account.patch",
      "0008-reasoning-role.patch",
      "0009-codex-account-local-files.patch",
      "0010-prompt-suggestions-allowlist.patch",
      "0011-background-compaction-codex-only.patch",
      "0012-resolve-model-selection.patch",
      "0013-claude-browser-code.patch",
      "0014-pi-openrouter-flash.patch",
      "0015-warm-host-mcp-gateway.patch",
      "0016-host-instructed-threads.patch",
      "0017-longer-idle-by-thread.patch",
      "0018-prepared-compaction.patch",
      "0019-purge-session-errors.patch",
      "0020-isolated-pi-rpc.patch",
      "0021-isolated-pi-session.patch",
      "0022-host-turn-admission.patch",
      "0023-host-mcp-approval-exempt.patch",
    ]);
  });

  test("a short commit, a moving ref or a mismatched archive url is refused", () => {
    const short = pinWith({
      production: { ...EMBEDDED_T3_PIN.production, commit: "180b54c5" },
    });
    expect(pinProblems(short)).toContain(
      "production: commit is not a full sha"
    );
    const branch = pinWith({
      reference: {
        ...EMBEDDED_T3_PIN.reference,
        source: {
          ...EMBEDDED_T3_PIN.reference.source,
          url: "https://codeload.github.com/pingdotgg/t3code/tar.gz/main",
        },
      },
    });
    expect(pinProblems(branch).join("\n")).toContain(
      "reference: source url is not the archive of"
    );
  });

  test("another host's binary or a malformed digest is refused", () => {
    const node = pinWith({
      node: {
        ...EMBEDDED_T3_PIN.node,
        binaries: {
          ...EMBEDDED_T3_PIN.node.binaries,
          "darwin-arm64": {
            sha256: "nothex",
            url: EMBEDDED_T3_PIN.node.binaries["darwin-x64"].url,
          },
        },
      },
    });
    expect(pinProblems(node)).toEqual([
      "node darwin-arm64: sha256 malformed",
      `node darwin-arm64: url is not ${EMBEDDED_T3_PIN.node.binaries["darwin-arm64"].url}`,
    ]);
  });

  test("a version bump without new binaries is refused", () => {
    const bumped = pinWith({
      node: { ...EMBEDDED_T3_PIN.node, version: "26.15.0" },
    });
    expect(pinProblems(bumped)).toHaveLength(4);
  });

  test("patches must be numbered rising in list order (a dropped number stays unused), hashed and given a purpose", () => {
    const pin = pinWith({
      patches: [
        { file: "0002-second.patch", purpose: "two", sha256: SHA_A },
        { file: "0004-fourth.patch", purpose: "four", sha256: SHA_A },
        { file: "0003-third.patch", purpose: " ", sha256: "x" },
      ],
    });
    expect(pinProblems(pin)).toEqual([
      "patch 0003-third.patch: not named NNNN-<name>.patch above the patch before it",
      "patch 0003-third.patch: sha256 malformed",
      "patch 0003-third.patch: no purpose",
    ]);
  });
});

describe("digests", () => {
  test("a wrong digest is refused, the pinned one passes", () => {
    expect(() => refuseUnlessDigest("source archive", SHA_A, SHA_B)).toThrow(
      `source archive: sha256 ${SHA_B} is not the pinned ${SHA_A}`
    );
    expect(() =>
      refuseUnlessDigest("source archive", SHA_A, SHA_A)
    ).not.toThrow();
  });

  test("a tree digest ignores listing order and changes with any file", () => {
    const files = [
      { path: "b.mjs", sha256: SHA_B },
      { path: "a.mjs", sha256: SHA_A },
    ];
    const one = treeDigestOf(files, sha256Hex);
    expect(treeDigestOf([...files].toReversed(), sha256Hex)).toBe(one);
    const changed = [
      { path: "b.mjs", sha256: SHA_A },
      { path: "a.mjs", sha256: SHA_A },
    ];
    expect(treeDigestOf(changed, sha256Hex)).not.toBe(one);
  });
});

describe("patches on disk", () => {
  const pinned = [
    { file: "0001-a.patch", purpose: "a", sha256: SHA_A },
    { file: "0002-b.patch", purpose: "b", sha256: SHA_B },
  ];

  test("the pinned patches, unchanged, pass", () => {
    expect(
      patchProblems(pinned, [
        { file: "0002-b.patch", sha256: SHA_B },
        { file: "0001-a.patch", sha256: SHA_A },
      ])
    ).toEqual([]);
  });

  test("a missing, changed or unlisted patch refuses the build", () => {
    expect(
      patchProblems(pinned, [
        { file: "0001-a.patch", sha256: SHA_B },
        { file: "0003-stray.patch", sha256: SHA_A },
      ])
    ).toEqual([
      `patch 0001-a.patch: sha256 ${SHA_B} is not the pinned ${SHA_A}`,
      "patch 0002-b.patch: missing",
      "patch 0003-stray.patch: not in the pin",
    ]);
  });
});

describe("the archive and upstream manifests", () => {
  const commit = EMBEDDED_T3_PIN.production.commit;

  test("entries outside the commit's folder or climbing out are refused", () => {
    const root = `t3code-${commit}/`;
    expect(archiveProblems([root, `${root}package.json`], commit)).toEqual([]);
    expect(archiveProblems([], commit)).toEqual(["archive is empty"]);
    expect(
      archiveProblems(
        [`${root}../evil`, "t3code-other/x", "/etc/passwd"],
        commit
      )
    ).toHaveLength(3);
  });

  test("a hard link, device or pipe in the archive is refused; files, folders and links pass", () => {
    expect(archiveKindProblems(["d", "-", "l"], 3)).toEqual([]);
    expect(archiveKindProblems(["d", "h", "c", "p", "h"], 5)).toEqual([
      "archive holds an entry of kind h",
      "archive holds an entry of kind c",
      "archive holds an entry of kind p",
    ]);
    expect(archiveKindProblems(["d"], 2)).toEqual([
      "archive lists 1 kinds for 2 entries",
    ]);
  });

  const root = {
    engines: { node: "26.14.0" },
    packageManager: "pnpm@12.26.0",
  };
  const server = {
    bin: { t3: "./dist/bin.mjs" },
    name: "t3",
    scripts: { "build:bundle": "vp pack" },
  };

  test("the pinned versions and server package pass", () => {
    expect(upstreamProblems(EMBEDDED_T3_PIN, root, server)).toEqual([]);
  });

  test("a revision that moved Node, pnpm or the server's bin is refused", () => {
    expect(
      upstreamProblems(
        EMBEDDED_T3_PIN,
        { engines: { node: "26.15.0" }, packageManager: "pnpm@12.27.0" },
        { ...server, bin: { t3: "./dist/cli.mjs" }, scripts: {} }
      )
    ).toEqual([
      "upstream packageManager pnpm@12.27.0 is not pnpm@12.26.0",
      "upstream engines.node 26.15.0 is not 26.14.0",
      "apps/server bin ./dist/cli.mjs is not ./dist/bin.mjs",
      "apps/server has no build:bundle script",
    ]);
  });
});

test("the build runs on a Mac or Linux x64 only", () => {
  expect(buildHostOf("darwin", "arm64")).toBe("darwin-arm64");
  expect(buildHostOf("darwin", "x64")).toBe("darwin-x64");
  expect(buildHostOf("linux", "x64")).toBe("linux-x64");
  expect(() => buildHostOf("linux", "arm64")).toThrow("Mac or Linux x64");
  expect(() => buildHostOf("win32", "x64")).toThrow("Mac or Linux x64");
});
