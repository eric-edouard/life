import { expect, test } from "bun:test";

import { checkMacLoginMigration } from "./mac-login-preflight";

const standard = () =>
  Promise.resolve("<dict><string>use-login-window-ui</string></dict>");
const clean = () => false;

test("Mac update preflight accepts a clean login database", async () => {
  await expect(
    checkMacLoginMigration(standard, clean)
  ).resolves.toBeUndefined();
});

test("Mac update stops on a dangling authorization rule, remaining files or an unreadable database", async () => {
  await expect(
    checkMacLoginMigration(
      () => Promise.resolve("<dict><string>app.life.unlock</string></dict>"),
      clean
    )
  ).rejects.toThrow("lock screen needs attention");
  await expect(
    checkMacLoginMigration(standard, (file) => file.endsWith(".bundle"))
  ).rejects.toThrow("lock screen needs attention");
  await expect(
    checkMacLoginMigration(() => Promise.resolve(null), clean)
  ).rejects.toThrow("couldn’t verify");
});
