import { statfsSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { parse } from "node:path";

import { LOCAL_SPEECH_LANGUAGES } from "../../core/local-speech-languages";
import { APP_DATA } from "../../core/platform";
import { computerLineOf, freeSpaceOf } from "../platform/computer-facts";
import {
  hasSpeechBundle,
  readSpeechModel,
  speechToRecheck,
} from "./speech-windows";

export const readComputerOnWindows = () => {
  const { bavail, bsize } = statfsSync(parse(APP_DATA).root);
  const model = readSpeechModel();
  const bundled = hasSpeechBundle();
  return {
    capable: !!model,
    speech: bundled
      ? {
          model,
          recheck: model ? undefined : speechToRecheck(),
          models: ["ultra", "v3"],
        }
      : undefined,
    line: computerLineOf({
      chip: cpus()[0]?.model,
      free: freeSpaceOf(bavail * bsize),
      memory: `${Math.round(totalmem() / 1024 ** 3)} GB`,
    }),
    localLanguages: bundled
      ? LOCAL_SPEECH_LANGUAGES.map(([, name]) => name)
      : [],
  };
};
