import { basename } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

export const SYSTEM = "docs/design/system";
export const APP = "apps/lifelog/apps/ios/Lifelog";

// A component file is named as its type; index.js and parts.js are not components.
const COMPONENT = /^[A-Z]/;
export const designComponents = () =>
  repoFiles(LIFE_CODE_DIR, [SYSTEM], [".js"])
    .filter((file) => COMPONENT.test(basename(file)))
    .sort();
