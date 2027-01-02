import { statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";

import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { readImageType } from "../../agent-service-reads/ask-files";
import { isOwnLife } from "../../core/platform";
import { notDone } from "../../core/refused";
import { storeAskFile } from "../../host/owner-requests/ask-file-writes";
import type { AgentService } from "../store/agent-service-writes";
import { recordKeptFileOwner } from "../store/agent-service-writes";
import { registeredAgentTool } from "./registered-agent-tool";

// A file an agent made, shown in his Life thread: its bytes are kept beside his attached files and only his own app
// reads them (`GET /files/<id>`), so nothing is published anywhere. Any file the agent can read may be named: a full
// turn already reads the disk, and the file goes only to his own phone. Never a `reads` turn's, never a second Life's.

/** Keeps the file at `path` and records ownership for `s`: returns the block that shows it and the kept file id. */
async function keepFile(
  agentService: AgentService,
  s: AssignmentRow,
  path: string
) {
  // A folder has no bytes, and a pipe would never end.
  if (
    !(
      isAbsolute(path) &&
      statSync(path, { throwIfNoEntry: false })?.isFile() === true
    )
  ) {
    throw notDone("give the absolute path of a file on this computer.");
  }
  const kept = await storeAskFile(Bun.file(path).stream());
  if ("refused" in kept) {
    throw notDone(`the file was not kept: ${kept.refused}.`);
  }
  recordKeptFileOwner(agentService.db, kept.id, {
    agent: s.agent_id,
    assignment: s.id,
  });
  const block =
    readImageType(path) === undefined
      ? `life:files\n${JSON.stringify([{ file: kept.id, name: basename(path) }])}`
      : `life:pictures\n["life:file:${kept.id}"]`;
  return `Kept on this computer, published nowhere (file id \`${kept.id}\`). Attach an image or a PDF to a request via \`reviewFiles: [{ file: "${kept.id}" }]\`, or put this block in your final answer (or work result), after your last tool call:\n\`\`\`${block}\n\`\`\``;
}

export const keptFileToolsOf = (agentService: AgentService) => [
  registeredAgentTool({
    access: "write",
    allowedAgentRoles: ["main", "worker"],
    input: z.object({ path: z.string().min(1).max(4000) }),
    isOffered: () => isOwnLife(),
    name: "keep_file",
    run: ({ path }, s) => keepFile(agentService, s, path),
    says: "Show the owner any file at `path`; publishes nothing.",
  }),
];
