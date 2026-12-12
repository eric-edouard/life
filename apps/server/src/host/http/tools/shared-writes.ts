import { CHANGE_REGISTERED_AGENT } from "./agent-tools";
import { CHANGE_APPOINTMENT } from "./appointment-tools";
import { CHANGE_DESIGN } from "./design-tools";
import { CHANGE_DIRECTORY_ENTRY } from "./directory-tools";
import { RECORD_INSTRUCTION, TELL_LIFE } from "./instruction-tools";
import { CORRECT_MEMORY, DELETE_FROM_MEMORY } from "./memory-correction-tools";
import { CHANGE_CHAT_MARKS } from "./messaging-tools";
import { SUBMIT_REQUEST_FOR_OWNER } from "./owner-request-tools";
import { REVOKE_PAIRED_APP } from "./pairing-tools";
import { CHANGE_SETTING, OPEN_MAC_STEP } from "./setting-tools";
import { CHANGE_TODO_ITEM } from "./todo-list-tools";

// The one list of the writes the connector and the agent tool server share (`SharedWrite`): the connector registers each
// (`mcp.ts`, `connectorWriteOf`), the agent tool server lists those of an agent's role (`agent-service/registered-agent-tools/agent-tool-mcp.ts`), in this order.

/** Every shared write, in the order the agent tool server and the connector list them. */
export const SHARED_WRITES = [
  SUBMIT_REQUEST_FOR_OWNER,
  CHANGE_REGISTERED_AGENT,
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  CHANGE_TODO_ITEM,
  CHANGE_APPOINTMENT,
  TELL_LIFE,
  CHANGE_SETTING,
  CHANGE_DIRECTORY_ENTRY,
  RECORD_INSTRUCTION,
  CHANGE_CHAT_MARKS,
  CHANGE_DESIGN,
  OPEN_MAC_STEP,
  REVOKE_PAIRED_APP,
];
