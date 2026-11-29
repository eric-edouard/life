import { expect, test } from "bun:test";
import { isToolsFirstOnPath } from "./paths";

test("a starting PATH has the exe's tools first only when its first entry is that folder", () => {
  const tools = "C:\\Users\\someone\\AppData\\Local\\Life\\tools\\bin";
  expect(
    isToolsFirstOnPath(
      `${tools};C:\\Users\\someone\\AppData\\Local\\Life\\tools\\git\\cmd;C:\\Windows`,
      tools
    )
  ).toBe(true);
  expect(isToolsFirstOnPath(tools.toUpperCase(), tools)).toBe(true);
  expect(isToolsFirstOnPath(`C:\\Windows;${tools}`, tools)).toBe(false);
  expect(isToolsFirstOnPath("C:\\Windows", tools)).toBe(false);
  expect(isToolsFirstOnPath("", tools)).toBe(false);
  expect(isToolsFirstOnPath(undefined, tools)).toBe(false);
});
