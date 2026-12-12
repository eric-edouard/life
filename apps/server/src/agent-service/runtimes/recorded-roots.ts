import {
  AGENT_SERVICE_AGENT_FOLDERS,
  AGENT_SERVICE_WORKTREES,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  PROJECT_WORK_FOLDERS,
} from "../../core/paths";
import { ARCHIVE } from "../../sources/archive/archived";
import type { RecordedRoots } from "./tool-results";

/**
 * Where his recorded data lies on disk (his data repo with its `imports/`, the archive, Life's state) and the agent's
 * own folders inside it: a file read under the first and none of the second reaches an agent as data
 * (`resultTextOf`). Claude's hook passes it; pi gets it through its spawn (`PI_EXTENSION_ENV.roots`).
 */
export const RECORDED_ROOTS: RecordedRoots = {
  own: [
    AGENT_SERVICE_AGENT_FOLDERS,
    AGENT_SERVICE_WORKTREES,
    PROJECT_WORK_FOLDERS,
  ],
  recorded: [OWNER_DATA_DIR, ARCHIVE, LIFE_STATE_DIR],
};
