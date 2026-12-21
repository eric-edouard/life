import { CHANGE_REGISTERED_AGENT } from "./agent-tools";
import { REMOVE_OR_RESTORE_LIFE_APPOINTMENT } from "./appointment-tools";
import { CHANGE_DESIGN } from "./design-tools";
import { CHANGE_DIRECTORY_ENTRY } from "./directory-tools";
import {
  APPLY_OWNER_INSTRUCTION,
  SAVE_OWNER_WORDS_TO_MEMORY,
} from "./instruction-tools";
import { CORRECT_MEMORY, DELETE_FROM_MEMORY } from "./memory-correction-tools";
import { CHANGE_LOCAL_CHAT_STATE } from "./messaging-tools";
import {
  ASK_OWNER_TO_UNLOCK_HOST,
  REQUEST_OWNER_FACE_ID,
  SUBMIT_REQUEST_FOR_OWNER,
} from "./owner-request-tools";
import { REVOKE_PAIRED_APP } from "./pairing-tools";
import { CHANGE_SETTING, OPEN_MAC_SETUP_STEP } from "./setting-tools";
import { CHANGE_TODO_ITEM } from "./todo-list-tools";

// The one list of the writes the connector and the agent tool server share (`SharedWrite`): the connector registers each
// (`mcp.ts`, `connectorWriteOf`), the agent tool server lists those of an agent's role (`agent-service/registered-agent-tools/agent-tool-mcp.ts`), in this order.

/** Every shared write, in the order the agent tool server and the connector list them. */
export const SHARED_WRITES = [
  SUBMIT_REQUEST_FOR_OWNER,
  REQUEST_OWNER_FACE_ID,
  ASK_OWNER_TO_UNLOCK_HOST,
  CHANGE_REGISTERED_AGENT,
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  CHANGE_TODO_ITEM,
  REMOVE_OR_RESTORE_LIFE_APPOINTMENT,
  SAVE_OWNER_WORDS_TO_MEMORY,
  CHANGE_SETTING,
  CHANGE_DIRECTORY_ENTRY,
  APPLY_OWNER_INSTRUCTION,
  CHANGE_LOCAL_CHAT_STATE,
  CHANGE_DESIGN,
  OPEN_MAC_SETUP_STEP,
  REVOKE_PAIRED_APP,
];
