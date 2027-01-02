import type { ChatTakes, Outgoing } from "../shared/chat-contract";
import { takesProblemOf } from "../shared/chat-takes";
import { isMailAddress } from "../shared/normalize";

/** Splits a comma-separated mail recipient header into trimmed non-empty entries. */
export const mailAddressesIn = (list = ""): string[] =>
  list
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);

const isAddressList = (list: string): boolean => {
  const parts = mailAddressesIn(list);
  return parts.length > 0 && parts.every(isMailAddress);
};

/** Total byte size of a draft's attachments. */
export const attachmentBytesOf = (d: Outgoing): number =>
  (d.files ?? []).reduce((n, f) => n + f.size, 0);

/** Shared mail draft refusal checks across Gmail (`gog`) and Apple Mail (`osascript`). */
export async function validateMailDraft(
  d: Outgoing,
  {
    addresses,
    maxBytes,
    takes,
  }: {
    addresses: () => Promise<readonly string[]> | readonly string[];
    maxBytes: number;
    takes: ChatTakes;
  }
): Promise<string | undefined> {
  const cannot = takesProblemOf(d, takes);
  if (cannot !== undefined && cannot !== "") return cannot;
  const { from = "", subject = "", to = "" } = d;
  if (from === "" || to === "" || subject === "") {
    return "a mail needs `from`, `to` and `subject`";
  }
  if (attachmentBytesOf(d) > maxBytes) {
    return `a mail's files are at most ${maxBytes / 1e6} MB together`;
  }
  if (!(await addresses()).includes(from.toLowerCase())) {
    return `${from} isn't one of his mail addresses`;
  }
  if (
    !(
      isAddressList(to) &&
      (d.cc === undefined || d.cc.trim() === "" || isAddressList(d.cc))
    )
  ) {
    return "`to` and `cc` are addresses separated by commas";
  }
  return undefined;
}
