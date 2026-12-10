import { appendJsonl } from "../../core/jsonl";
import { ReadReply } from "../../records/read-reply";
import { READ_REPLIES, readReplyPath } from "../store/memory-paths";

/**
 * Stores one reply line in the month file of its batch's first message (`firstAt`): the one writer of
 * memory/read-replies/ (or of a trial folder).
 */
export const storeReply = (
  line: ReadReply,
  firstAt: string,
  where = READ_REPLIES
) => appendJsonl(readReplyPath(firstAt, where), ReadReply, [line]);
