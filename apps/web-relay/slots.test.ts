import { expect, test } from "bun:test";

import { slotsOf } from "./slots";

/** Slots on a clock the test moves. */
function clocked(perKey: number, total: number) {
  let at = 0;
  const slots = slotsOf(perKey, total, () => at);
  return {
    later: () => {
      at += 1;
    },
    slots,
  };
}

test("relay-slots-per-key: a key past its count is refused, and a released slot frees its key", () => {
  const { slots } = clocked(2, 10);
  const first = slots.take("mac");
  expect(slots.take("mac")).not.toBeNull();
  expect(slots.take("mac")).toBeNull();
  expect(slots.take("other")).not.toBeNull();
  first?.release();
  first?.release();
  expect(slots.take("mac")).not.toBeNull();
  expect(slots.size).toBe(3);
  // Moving to a full key is refused, and the slot stays where it was.
  const moving = slots.take("third");
  expect(moving?.rekey("mac")).toBe(false);
  expect(moving?.rekey("fourth")).toBe(true);
  expect(slots.take("third")).not.toBeNull();
});

test("relay-slots-evict-idlest: at the total, the slot idle longest is closed for the new one", () => {
  const { later, slots } = clocked(5, 2);
  const closed: string[] = [];
  const a = slots.take("a", () => {
    closed.push("a");
  });
  later();
  slots.take("b", () => {
    closed.push("b");
  });
  later();
  a?.touch();
  later();
  expect(
    slots.take("c", () => {
      closed.push("c");
    })
  ).not.toBeNull();
  expect(closed).toEqual(["b"]);
  expect(slots.size).toBe(2);
});

test("relay-slots-never-evict-busy: a slot with something in flight is never closed to make room", () => {
  const { later, slots } = clocked(5, 2);
  const closed: string[] = [];
  slots
    .take("a", () => {
      closed.push("a");
    })
    ?.busy(1);
  later();
  const b = slots.take("b", () => {
    closed.push("b");
  });
  b?.busy(1);
  later();
  expect(slots.take("c")).toBeNull();
  b?.busy(-1);
  later();
  expect(slots.take("c")).not.toBeNull();
  expect(closed).toEqual(["b"]);
});

test("relay-slots-refuse-without-close: slots that can't be closed are never pushed out; the new one is refused", () => {
  const { slots } = clocked(5, 2);
  slots.take("a");
  slots.take("b");
  expect(slots.take("c", () => undefined)).toBeNull();
  expect(slots.size).toBe(2);
});
