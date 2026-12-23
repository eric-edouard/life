import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { writeJson } from "../../core/files";
import { WINDOWS } from "../../core/platform";
import { archiveCheckpointPath } from "../../sources/archive/archived";
import { matrixService } from "../../sources/matrix/matrix-service";
import { networkNamed } from "../../sources/shared/networks";
import { readBridgeCheck } from "./bridge-check";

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
