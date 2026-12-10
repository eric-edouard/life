import type { Db } from "@voice/db";
import { logChange } from "./change-log";

export function logMacChanged(db: Db) {
  return db.transaction((tx) => logChange(tx, "mac", "mac"));
}
