import { expect, test } from "bun:test";

import { IntegrationAppearanceSchema } from "./integration";
import {
  isSafeSvgPath,
  resolvePluginIconPaths,
  withResolvedPluginIcon,
} from "./plugin-icon";

test("isSafeSvgPath allows standard 24x24 SVG path commands and rejects markup or URLs", () => {
  expect(isSafeSvgPath("M12 2a8 8 0 0 0-8 8v12")).toBe(true);
  expect(isSafeSvgPath("m4 17 6-6-6-6")).toBe(true);
  expect(isSafeSvgPath("")).toBe(false);
  expect(isSafeSvgPath("   ")).toBe(false);
  expect(isSafeSvgPath("L10 10")).toBe(false);
  expect(isSafeSvgPath("<svg><path d='M0 0'/></svg>")).toBe(false);
  expect(isSafeSvgPath("M0 0 url(https://evil.test)")).toBe(false);
  expect(isSafeSvgPath(`M0 0 ${"L1 1 ".repeat(1000)}`)).toBe(false);
});

test("resolvePluginIconPaths resolves Lucide ghost/phantom and lets custom path win", () => {
  const ghost = resolvePluginIconPaths({ symbol: "ghost" });
  expect(ghost?.length).toBe(3);
  expect(resolvePluginIconPaths({ symbol: "phantom" })).toEqual(ghost);
  expect(ghost?.every((d) => isSafeSvgPath(d))).toBe(true);

  const custom = "M5 5h14v14H5z";
  expect(resolvePluginIconPaths({ path: custom, symbol: "ghost" })).toEqual([
    custom,
  ]);
  expect(resolvePluginIconPaths({ symbol: "unknown-icon" })).toBeUndefined();
});

test("withResolvedPluginIcon attaches iconPaths and IntegrationAppearanceSchema validates path", () => {
  const resolved = withResolvedPluginIcon({ symbol: "ghost" });
  expect(resolved?.iconPaths?.length).toBe(3);

  expect(
    IntegrationAppearanceSchema.safeParse({
      path: "M4 12h16",
      symbol: "ghost",
    }).success
  ).toBe(true);
  expect(
    IntegrationAppearanceSchema.safeParse({ path: "<script>alert(1)</script>" })
      .success
  ).toBe(false);
});
