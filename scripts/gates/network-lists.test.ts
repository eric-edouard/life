import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { NETWORKS } from "@life/server/src/sources/shared/networks";

// The lists of networks that must be written out, checked against the networks' own entries: a compiled program's file
// imports, a page's script and a workflow can't read `NETWORKS`. Everything else that lists networks reads them.

const read = (file: string) => readFileSync(join(LIFE_CODE_DIR, file), "utf8");
const sorted = (list: readonly string[]) =>
  list.toSorted((a, b) => a.localeCompare(b));
const names = sorted(NETWORKS.map((n): string => n.name));
const quoted = (list = "") =>
  sorted([...list.matchAll(/["']([a-z]+)["']/g)].map((m) => m[1] ?? ""));

test("network-lists-windows: each network's mark is drawn and served in Life's window on Windows", () => {
  const drawn = /const PICTURES = new Set\(\[([^\]]+)\]/.exec(
    read("apps/server/src/host/windows/overview/overview-draw.js")
  )?.[1];
  expect(quoted(drawn)).toEqual(names);
  const served =
    read("apps/server/src/host/windows/overview/overview-page.ts") +
    read("apps/server/src/host/windows/setup-server.ts");
  for (const name of names) {
    expect(served).toContain(`"/marks/networks/${name}.png"`);
    expect(
      existsSync(join(LIFE_CODE_DIR, `assets/marks/networks/${name}.png`))
    ).toBe(true);
  }
});

test("network-lists-windows-release: the installed Windows release is checked for each network's bridge", () => {
  const checked = /\$bridges = @\(([^)]+)\)/.exec(
    read(".github/workflows/release.yml")
  )?.[1];
  expect(quoted(checked)).toEqual(names);
});

test("network-lists-iphone: the iPhone may open each network's app, and has its mark", () => {
  for (const file of ["apps/ios/project.yml", "apps/ios/Life/Info.plist"]) {
    const schemes =
      /LSApplicationQueriesSchemes(?::|<\/key>)\s*(\[[^\]]+\]|<array>[\s\S]+?<\/array>)/
        .exec(read(file))?.[1]
        ?.match(/[a-z][a-z-]+(?=[,\]<])/g);
    for (const { appOpenUrl } of NETWORKS) {
      expect(schemes, file).toContain(appOpenUrl.split(":")[0] ?? "");
    }
  }
  for (const name of names) {
    expect(
      existsSync(
        join(
          LIFE_CODE_DIR,
          `apps/ios/Life/Marks.xcassets/network.${name}.imageset`
        )
      )
    ).toBe(true);
  }
});

// Samples a preview draws, not names anyone is shown by.
const SAMPLES = [
  "apps/ios/Life/Settings/Areas/ReadReceiptsPage.swift",
  "apps/ios/Life/Settings/Previews/PrivacyPreviews.swift",
];

test("network-lists-one-copy: the phones and the Mac write no network's name beside its source again", () => {
  // regression case: network-lists-android-messaging. Android's Messaging came with a second copy of the names.
  const pair = new RegExp(
    NETWORKS.map((n) => `"${n.name}"(?:[:,]| to) ?"${n.label}"`).join("|")
  );
  expect(pair.test('"line" to "LINE"')).toBe(true);
  expect(pair.test('"line": "LINE"')).toBe(true);
  const copies = repoFiles(
    LIFE_CODE_DIR,
    ["apps/ios", "apps/mac", "apps/android"],
    [".swift", ".kt"]
  ).filter(
    (f) =>
      !(
        /\/(?:Tests|test|androidTest)\//.test(f) ||
        f.includes("/BridgedNetworks.")
      ) && pair.test(read(f))
  );
  expect(sorted(copies)).toEqual(SAMPLES);
});

test("network-lists-send-guard: the guard's hook loads the networks' entries and nothing they pull in", () => {
  // The hook refuses every call when it can't load, so the entries import types alone.
  const imports = [
    ...read("apps/server/src/sources/shared/networks.ts").matchAll(
      /^(?:import|export .* from)\b.*$/gm
    ),
  ].map(([line]) => line);
  expect(imports.filter((line) => !line.startsWith("import type "))).toEqual(
    []
  );
});
