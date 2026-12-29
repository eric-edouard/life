import { z } from "zod";

import { Refused } from "../../../core/refused";
import { refuseOutwardInCopy } from "../../../core/replay";
import {
  listBackupSnapshots,
  restoreBackupSnapshot,
} from "../../backups/restore-snapshot";
import { isOwnersApp } from "../../connector/tool-call";
import { connectorTool } from "../mcp-tool";

const OWNER_APP_ONLY_REFUSAL =
  "Not done: listing or restoring backups comes only from his phone or Mac app.";

/** Owner-app-only tools for listing verified complete backups and restoring an older backup snapshot. */
export const BACKUP_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({}).strict(),
    isHisOnly: true,
    name: "list_backup_snapshots",
    ownerAppOnly: "phoneOrMac",
    ownerAppRefusal: OWNER_APP_ONLY_REFUSAL,
    run: async (_args, caller) => {
      if (!isOwnersApp(caller)) {
        throw new Refused("not_done", OWNER_APP_ONLY_REFUSAL);
      }
      return await listBackupSnapshots();
    },
    says: "Lists verified complete backup snapshots available for restore from {{owner}}'s phone or Mac app.",
    surfaces: ["connector"],
  }),
  connectorTool({
    access: "write",
    input: z
      .object({
        confirmed: z
          .literal(true)
          .describe("Explicit owner confirmation before replacing live data"),
        snapshotId: z
          .string()
          .min(8)
          .max(128)
          .regex(/^[a-f0-9]+$/iu, "expected hex snapshot id")
          .describe(
            "Verified complete Life snapshot ID from list_backup_snapshots"
          ),
      })
      .strict(),
    isHisOnly: true,
    name: "restore_backup_snapshot",
    ownerAppOnly: "phoneOrMac",
    ownerAppRefusal: OWNER_APP_ONLY_REFUSAL,
    run: async ({ confirmed, snapshotId }, caller) => {
      if (!isOwnersApp(caller)) {
        throw new Refused("not_done", OWNER_APP_ONLY_REFUSAL);
      }
      refuseOutwardInCopy("restoring a backup snapshot");
      return await restoreBackupSnapshot({ confirmed, snapshotId });
    },
    says: "Restores a verified complete backup snapshot on {{owner}}'s computer from {{owner}}'s phone or Mac app (requires confirmed: true).",
    surfaces: ["connector"],
  }),
];
