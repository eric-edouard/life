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
  const page = codeOf("ComputerPage.swift");
  // On the page only the computer's own power (plus alert/trouble, accessibility layout, and whether this device can
  // unlock a computer — true on iPhone, false on Mac Catalyst) decides, never Unlock's state or the lock.
  expect(page).toContain("canUnlock: PhoneServices.canUnlockComputer");
  expect(page).toMatch(
    /private var showsKeysBeside: Bool \{\s*state\.power == \.awake && !\(isLeftTyped && !isKeyAway\) && !\(trouble != nil && !isKeyAway\)\s*&& !typeSize\.isAccessibilitySize\s*\}/
  );
  expect(page).toMatch(
    /if showsKeysBeside \{[\s\S]*?GlassEffectContainer \{\s*VStack\([^{]*\{\s*if canUnlock \{ unlockKey \}/
  );
  expect(page).toMatch(
    /else if state\.power == \.awake, !showsKeysBeside \{\s*GlassEffectContainer \{\s*HStack\([^{]*\{\s*if canUnlock \{ unlockKey \}/
  );
  const [, unlockKey = ""] = page.split("private var unlockKey: some View {");
  const [unlockKeyBody = ""] = unlockKey.split("\n    }\n");
  expect(unlockKeyBody).toContain("UnlockRoundKey(");
  expect(unlockKeyBody).not.toMatch(/\b(?:if|switch|guard)\b/);
});
