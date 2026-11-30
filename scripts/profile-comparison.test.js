import { expect, test } from "bun:test";
import { scenes } from "../docs/design/2026-12-01-profile/states.js";

const fixturePath =
  "../apps/lifelog/apps/ios/Lifelog/Profile/profile-comparison.json";

test("native profile gallery carries every design scene without changing its facts", async () => {
  const fixture = await Bun.file(new URL(fixturePath, import.meta.url)).json();
  const expanded = fixture.states.map(({ profile, ...state }) => ({
    ...state,
    profile: fixture.profiles[profile],
  }));
  expect(expanded).toEqual(scenes);
});
