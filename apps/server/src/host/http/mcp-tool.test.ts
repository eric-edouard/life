import { expect, test } from "bun:test";
import { answerPageOf, withinBudgetOf } from "./mcp-tool";

test("the budget's cut, measured once per item, is the one halving each whole serialization found", () => {
  const read = {
    decisions: Array.from({ length: 123 }, (_, i) => ({
      ref: `dec_/${i}`,
      text: "x".repeat(i % 7 === 0 ? 300 : 40),
    })),
    other: [1, 2],
    total: 123,
  };
  // The serialization it replaced: the whole cut object at each halving.
  const halvedOf = (budget: number) => {
    let kept = read.decisions.length;
    let text = JSON.stringify(read);
    while (text.length > budget && kept > 1) {
      kept = Math.ceil(kept / 2);
      text = JSON.stringify({
        ...read,
        cut: {
          field: "decisions",
          kept,
          of: 123,
          why: `over ${budget} characters: narrow the read (a smaller limit, a filter)`,
        },
        decisions: read.decisions.slice(0, kept),
      });
    }
    return text;
  };
  for (const budget of [10, 300, 999, 1000, 4321, 8000, 9500, 12_000]) {
    expect(withinBudgetOf(read, budget)).toBe(halvedOf(budget));
  }
});

test("a paged read gives the page asked for with the next cursor, and stays whole when no page is asked", () => {
  const read = { sections: ["s"], todoItems: ["a", "b", "c", "d", "e"] };
  expect(answerPageOf(read, "todoItems")).toBe(read);
  expect(answerPageOf(read, "todoItems", 2)).toEqual({
    next: "2",
    sections: ["s"],
    todoItems: ["a", "b"],
  });
  expect(answerPageOf(read, "todoItems", 2, "4")).toEqual({
    sections: ["s"],
    todoItems: ["e"],
  });
  expect(answerPageOf(read, "todoItems", undefined, "3")).toEqual({
    sections: ["s"],
    todoItems: ["d", "e"],
  });
  expect(answerPageOf("text", "todoItems", 2)).toBe("text");
});
