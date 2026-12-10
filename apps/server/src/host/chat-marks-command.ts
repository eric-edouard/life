import { parseArgs } from "node:util";
import { thrownErrorOf } from "../core/thrown-error";
import { ChatMarksChange } from "../records/chat-mark";
import { changeChatMarks } from "./chat-marks";

// `bun life chat-marks '<change>' --said '…'`: his Life-only chat marks from a shell, run by his own sessions on his
// words, never by a desk agent (`host/cli.ts` refuses it under `LIFE_DESK_AGENT`, and the send guard does in an agent's
// shell: `OWNER_WRITES`). The same writer as his tap and Ask Life (`changeChatMarks`), the change as
// `change_chat_marks` takes it.

const USAGE = `usage: bun life chat-marks '<change as change_chat_marks takes it, JSON>' --said '…'`;

/** Runs `bun life chat-marks …`; a usage mistake prints the usage, a refusal its reason. */
export async function chatMarksCommand(args: string[]) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args,
    options: { said: { type: "string" } },
  });
  const [json] = positionals;
  if (!(json && values.said)) {
    console.error(USAGE);
    return 2;
  }
  try {
    const change = ChatMarksChange.parse(JSON.parse(json));
    const done = await changeChatMarks(change, {
      from: "terminal",
      said: values.said,
    });
    console.log(JSON.stringify(done, null, 2));
    return 0;
  } catch (e) {
    console.error(thrownErrorOf(e).message);
    return 2;
  }
}
