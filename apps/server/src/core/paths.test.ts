import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  IS_COMPILED_HELPER,
  isToolsFirstOnPath,
  LIFE_CODE_DIR,
  selfCommandOf,
} from "./paths";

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

test("this same program runs with its arguments: the compiled exe, or a checkout's bun and Life's entry", () => {
  const command = selfCommandOf(["voice", "status"]);
  // The program itself, always: never a second copy of Life's code.
  expect(command[0]).toBe(process.execPath);
  // A checkout names its entry; the compiled exe carries it (`IS_COMPILED_HELPER`).
  expect(command.slice(1, -2)).toEqual(
    IS_COMPILED_HELPER
      ? []
      : [join(LIFE_CODE_DIR, "apps/server/src/desk/life-entry.ts")]
  );
  expect(command.slice(-2)).toEqual(["voice", "status"]);
});
