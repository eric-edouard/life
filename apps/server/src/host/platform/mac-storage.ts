import { existsSync } from "node:fs";

import { LIFE_STATE_DIR } from "../../core/paths";
import {
  APP_FOLDERS,
  APP_MACHINE_DIR,
  MACHINE_DIR,
  MOVE_PARKED_FILE,
  isMoveSuppressedOnDisk,
  isMac,
} from "../../core/platform";
export const canUseMacStorage = () =>
  isMac &&
  LIFE_STATE_DIR === APP_FOLDERS.state &&
  MACHINE_DIR === APP_MACHINE_DIR &&
  !existsSync(MOVE_PARKED_FILE) &&
  !isMoveSuppressedOnDisk();
