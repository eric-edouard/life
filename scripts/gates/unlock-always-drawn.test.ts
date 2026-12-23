import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { swiftCodeOf } from "./gate-source.test";

// The owner, 23 Dec 2026: Unlock "completely disappeared" once the computer was unlocked. Its words per state are
// Kit's `UnlockStateTests`; this holds the view to drawing the key whatever the state.

const AREAS = join(import.meta.dir, "../../apps/ios/Life/Settings/Areas");
const codeOf = (file: string) =>
  swiftCodeOf(readFileSync(join(AREAS, file), "utf8"));

test("Unlock is drawn in every state, locked or not", () => {
  const look = codeOf("UnlockLook.swift");
  const [, key = ""] = look.split("struct UnlockRoundKey: View {");
  const [body = ""] = key.split("\n}\n");
  expect(body).toContain('title: "Unlock"');
  expect(body).not.toMatch(/\b(?:if|switch|guard)\b/);
  // On the page only the computer's own power decides, never Unlock's state or the lock.
  expect(codeOf("ComputerPage.swift")).toMatch(
    /else if state\.power == \.awake \{\s*GlassEffectContainer \{\s*HStack\([^{]*\{\s*UnlockRoundKey\(/
  );
});
