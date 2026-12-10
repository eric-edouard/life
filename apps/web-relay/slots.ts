// What the relay holds open (connections, a Mac's asks, writes), counted per key and in all. At the total, the slot idle
// longest with nothing in flight is closed to make room, so whoever holds slots without using them goes first; a slot
// that can't be closed is never pushed out, and the new one is refused instead. Both maps hold open slots only.

export interface Slot {
  /** Something in flight starts (1) or ends (-1): a slot with anything in flight is never closed to make room. */
  busy: (delta: 1 | -1) => void;
  /** Moves the slot to `key`; false, and it stays where it was, when `key` is full. */
  rekey: (key: string) => boolean;
  release: () => void;
  /** Bytes moved: the slot is no longer idle. */
  touch: () => void;
}

interface Held {
  busy: number;
  close?: () => void;
  key: string;
  touched: number;
}

/** Slots of at most `perKey` per key (a number, or one per key) and `total` in all. */
export function slotsOf(
  perKey: number | ((key: string) => number),
  total: number,
  now: () => number = Date.now
) {
  const held = new Map<Slot, Held>();
  const counts = new Map<string, number>();
  const isFull = (key: string) =>
    (counts.get(key) ?? 0) >=
    (typeof perKey === "number" ? perKey : perKey(key));
  const count = (key: string, delta: number) => {
    const n = (counts.get(key) ?? 0) + delta;
    if (n > 0) {
      counts.set(key, n);
    } else {
      counts.delete(key);
    }
  };
  const closeIdlest = () => {
    let idlest: [Slot, Held] | undefined;
    for (const entry of held) {
      const [, h] = entry;
      if (
        h.close &&
        h.busy === 0 &&
        !(idlest && idlest[1].touched <= h.touched)
      ) {
        idlest = entry;
      }
    }
    if (!idlest) {
      return false;
    }
    idlest[0].release();
    idlest[1].close?.();
    return true;
  };
  return {
    get size() {
      return held.size;
    },
    /** A slot for `key`, or null when its key is full, or all are and none may be closed. */
    take(key: string, close?: () => void): Slot | null {
      if (isFull(key) || (held.size >= total && !closeIdlest())) {
        return null;
      }
      const h: Held = { busy: 0, close, key, touched: now() };
      const slot: Slot = {
        busy(delta) {
          h.busy += delta;
          h.touched = now();
        },
        rekey(next) {
          if (next === h.key) {
            return true;
          }
          if (isFull(next)) {
            return false;
          }
          count(h.key, -1);
          count(next, 1);
          h.key = next;
          return true;
        },
        release() {
          if (held.delete(slot)) {
            count(h.key, -1);
          }
        },
        touch() {
          h.touched = now();
        },
      };
      held.set(slot, h);
      count(key, 1);
      return slot;
    },
  };
}

export type Slots = ReturnType<typeof slotsOf>;
