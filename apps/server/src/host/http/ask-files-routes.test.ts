import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

import {
  ASK_FILES_DIR,
  askFilePathOf,
} from "../../agent-service-reads/ask-files";
import * as requestState from "../../memory/owner-requests/submitted-request-state";
import { askFileRoutes } from "./ask-files-routes";

test("GET /files/:id cannot restore an unheld picture through a request link", async () => {
  const id = `file_${"a".repeat(64)}`;
  const path = askFilePathOf(id);
  mkdirSync(ASK_FILES_DIR, { recursive: true });
  writeFileSync(path, Buffer.from("89504e470d0a1a0a0000000d", "hex"), {
    flag: "wx",
  });
  const requests = spyOn(requestState, "readAll");
  try {
    const response = await askFileRoutes().request(
      `http://localhost/files/${id}`
    );
    expect(response.status).toBe(404);
    expect(requests).not.toHaveBeenCalled();
  } finally {
    requests.mockRestore();
    rmSync(path, { force: true });
  }
});
