import type { Update } from "../contracts/contract";
import type { hearAnswer } from "./main-session-lines";

// Each of his messages holds its own answer. A turn may take several of them (`Runtime.steer`): what Life begins to say
// or do goes to his newest one still open, and stays with it to its end, whatever he sends meanwhile.

type Heard = ReturnType<typeof hearAnswer>;

/** A turn's answers by thread entry. `openOf` lists his open messages, oldest first, `hearOf` starts hearing the answer of one. */
export function messageAnswers(
  first: number,
  openOf: () => readonly number[],
  hearOf: (entry: number) => Heard
) {
  const heard = new Map([[first, hearOf(first)]]);
  /** The entry each message and tool call of Life's began on. */
  const begunOn = new Map<string, number>();
  let last = first;
  const at = (entry: number): Heard => {
    const known = heard.get(entry);
    if (known) {
      return known;
    }
    const opened = hearOf(entry);
    heard.set(entry, opened);
    return opened;
  };
  return {
    hear(u: Update): void {
      const part =
        u.kind === "words"
          ? `message:${u.message ?? ""}`
          : u.kind === "working"
            ? `tool:${u.id}`
            : undefined;
      if (part === undefined) {
        at(last).hear(u);
        return;
      }
      let entry = begunOn.get(part);
      if (entry === undefined) {
        entry = openOf().at(-1) ?? first;
        begunOn.set(part, entry);
        last = entry;
      }
      at(entry).hear(u);
    },
    /** Where the turn's end is told: the entry Life's newest words or work are on, or his newest open one when that got an answer of its own, or when the turn failed (what Life had said before stays). */
    last(isOk: boolean): { entry: number; heard: Heard } {
      const open = openOf();
      const entry = isOk && open.includes(last) ? last : (open.at(-1) ?? first);
      return { entry, heard: at(entry) };
    },
    /** What Life had said on `entry` before it went on with a later one. */
    async leftOn(entry: number): Promise<{ refs: string[]; text: string }> {
      return (await heard.get(entry)?.left()) ?? { refs: [], text: "" };
    },
  };
}
