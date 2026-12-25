import { isAbsolute } from "node:path";

import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  readImageType,
  storeAskFile,
} from "../../agent-service-reads/ask-files";
import { isOwnLife } from "../../core/platform";
import { notDone } from "../../core/refused";
import type { AgentService } from "../store/agent-service-writes";
import { recordKeptFileOwner } from "../store/agent-service-writes";
import { registeredAgentTool } from "./registered-agent-tool";

// A picture an agent made, shown in his Life thread: its bytes are kept beside his attached files and only his own app
// reads them (`GET /files/<id>`), so nothing is published anywhere. Any image the agent can read may be named: a full
// turn already reads the disk, and the picture goes only to his own phone. Never a `reads` turn's, never a second Life's.

/** Keeps the image at `path` and records ownership for `s`: returns the `pictures` block and kept file id. */
async function keepPicture(
  agentService: AgentService,
  s: AssignmentRow,
  path: string
) {
  if (!(isAbsolute(path) && readImageType(path) !== undefined)) {
    throw notDone(
      "give the absolute path of an image file on this computer: PNG, JPEG, WebP, HEIC or GIF."
    );
  }
  const kept = await storeAskFile(Bun.file(path).stream());
  if ("refused" in kept) {
    throw notDone(`the picture was not kept: ${kept.refused}.`);
  }
  recordKeptFileOwner(agentService.db, kept.id, {
    agent: s.agent_id,
    assignment: s.id,
  });
  return `Kept on this computer, published nowhere (file id \`${kept.id}\`). Attach to a request via \`reviewFiles: [{ file: "${kept.id}" }]\`, or put this block in your final answer (or work result), after your last tool call:\n\`\`\`life:pictures\n["life:file:${kept.id}"]\n\`\`\``;
}

export const pictureToolsOf = (agentService: AgentService) => [
  registeredAgentTool({
    access: "write",
    allowedAgentRoles: ["main", "worker"],
    input: z.object({ path: z.string().min(1).max(4000) }),
    isOffered: () => isOwnLife(),
    name: "keep_picture",
    run: ({ path }, s) => keepPicture(agentService, s, path),
    says: "Show the owner an image file at `path`; publishes nothing.",
  }),
];
