import { afterEach, expect, test } from "bun:test";
import { rmSync, statSync, utimesSync } from "node:fs";

import {
  changeImessageAutomation,
  IMESSAGE_AUTOMATION,
  readImessageAutomation,
  writeImessageAutomation,
} from "./imessage-automation";

afterEach(() => {
  rmSync(IMESSAGE_AUTOMATION, { force: true });
});

test("writeImessageAutomation invalidates the read cache immediately, even within the same mtimeMs", () => {
  writeImessageAutomation({
    acts: ["reaction"],
    provenFor: "0.26.6 25B200",
    testRows: ["imessage:row-1"],
  });
  const first = readImessageAutomation();
  expect(first).toEqual({
    acts: ["reaction"],
    provenFor: "0.26.6 25B200",
    testRows: ["imessage:row-1"],
  });
  const { atime, mtime } = statSync(IMESSAGE_AUTOMATION);

  writeImessageAutomation({
    acts: ["reaction", "reply"],
    provenFor: "0.26.6 25B200",
    testRows: ["imessage:row-1", "imessage:row-2"],
  });
  // Force the exact same mtime as the previous write to guarantee same-ms cache invalidation.
  utimesSync(IMESSAGE_AUTOMATION, atime, mtime);
  expect(readImessageAutomation()).toEqual({
    acts: ["reaction", "reply"],
    provenFor: "0.26.6 25B200",
    testRows: ["imessage:row-1", "imessage:row-2"],
  });

  changeImessageAutomation({ acts: [], testRows: ["imessage:row-3"] });
  expect(readImessageAutomation()).toEqual({
    acts: [],
    provenFor: "0.26.6 25B200",
    testRows: ["imessage:row-1", "imessage:row-2", "imessage:row-3"],
  });
});
