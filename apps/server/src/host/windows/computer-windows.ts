import { statfsSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { parse } from "node:path";
import { APP_DATA } from "../../core/platform";
import { computerLineOf, freeSpaceOf } from "../platform/computer-facts";
export const readComputerOnWindows = () => {
  const { bavail, bsize } = statfsSync(parse(APP_DATA).root);
  return {
    capable: false,
    line: computerLineOf({
      chip: cpus()[0]?.model,
      free: freeSpaceOf(bavail * bsize),
      memory: `${Math.round(totalmem() / 1024 ** 3)} GB`,
    }),
    localLanguages: [] as string[],
  };
};
