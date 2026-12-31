import { existsSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "./paths";
import { APP_FOLDERS, APP_MACHINE_DIR } from "./platform";

/**
 * What must be readable while Life's encrypted folder is locked (`LifeStorage` in the Mac app): which volume to open and
 * the update's recovery, beside Life's folder. Nothing personal goes there.
 */
export const STORAGE_CONTROL_DIR = `${APP_MACHINE_DIR} Storage`;

/**
 * Where the app, its recovery watcher and the server meet for an update. On a Mac whose folder is encrypted it is in the
 * control folder: the watcher puts the previous app back when Life can't start, so with that folder locked. The app
 * asks the same question (`LifeStorage.updates`). A test's or a checkout's own state never leads to the live one.
 */
export const hostUpdateDirOf = (
  stateDir = LIFE_STATE_DIR,
  live = APP_FOLDERS.state,
  control = STORAGE_CONTROL_DIR
): string =>
  join(
    stateDir === live && existsSync(join(control, "volume.json"))
      ? control
      : stateDir,
    "host-update"
  );
