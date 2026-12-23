import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { writeJson } from "../../core/files";
import { WINDOWS } from "../../core/platform";
import { archiveCheckpointPath } from "../../sources/archive/archived";
import { matrixService } from "../../sources/matrix/matrix-service";
import { networkNamed } from "../../sources/shared/networks";
import { networkSetupOf } from "../integrations/network-setup";
import type { BridgeCheck } from "./bridge-check";
import { readBridgeCheck } from "./bridge-check";

const setupOf = (check: BridgeCheck) =>
  networkSetupOf({
    check,
    hasMessages: false,
    isLinkedDevice: false,
    isOn: false,
    takesOwnKeys: false,
  });

// WhatsApp's bridge is the Mac's: on Windows it is a linked device, whose store has no capture issue.
test.skipIf(WINDOWS)(
  "a connected WhatsApp bridge says its store's capture issue",
  async () => {
    const addedSpy = spyOn(matrixService, "isBridgeAdded").mockReturnValue(
      true
    );
    const loginsSpy = spyOn(matrixService, "readLogins").mockResolvedValue([
      { state: { state_event: "CONNECTED" } },
    ]);
    const issueFile = archiveCheckpointPath("whatsapp-bridge-issue");
    writeJson(issueFile, {
      reason: "Link the WhatsApp account used by this archive.",
    });
    try {
      expect(await readBridgeCheck(networkNamed("whatsapp"))).toMatchObject({
        isAdded: true,
        ok: false,
        signedIn: true,
        text: "Link the WhatsApp account used by this archive.",
      });
    } finally {
      rmSync(issueFile, { force: true });
      addedSpy.mockRestore();
      loginsSpy.mockRestore();
    }
  }
);

test("bridge-check-carried-keys: a half-added Telegram is finished from the phone where the build carries Life's keys, else at the computer", async () => {
  const added = spyOn(matrixService, "isBridgeAdded").mockReturnValue(true);
  const linked = spyOn(matrixService, "isBridgeLinked").mockReturnValue(false);
  const id = { isNumber: true, path: "network.api_id" };
  const hash = { isNumber: false, path: "network.api_hash" };
  const checkWith = (pending: (typeof id)[], hasKeys: boolean) =>
    readBridgeCheck(networkNamed("telegram"), {
      carried: () =>
        hasKeys ? { [hash.path]: "x", [id.path]: "1" } : undefined,
      pending: () => Promise.resolve(pending),
    });
  try {
    const finish = await checkWith([id, hash], true);
    expect(finish).toMatchObject({
      canReconnectFromPhone: true,
      isAdded: true,
      needsSignIn: true,
      signedIn: false,
    });
    expect(finish.needsKeys).toBeUndefined();
    expect(setupOf(finish)).toBe("finish");
    // No registration in the build, or one key already his: his to finish at the computer.
    for (const check of [
      await checkWith([id, hash], false),
      await checkWith([hash], true),
    ]) {
      expect(check).toMatchObject({ needsKeys: true });
      expect(check.canReconnectFromPhone).toBeUndefined();
      expect(setupOf(check)).toBe("needs_keys");
    }
  } finally {
    added.mockRestore();
    linked.mockRestore();
  }
});
