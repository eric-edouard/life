import { expect, test } from "bun:test";
import { join } from "node:path";
import { type StatusRow, syncStatusOf } from "../apps/design/src/shown-kind";
import { readShownKindPages, SHOWN_KINDS } from "./shown-kinds";

test("the Swift-only kinds are read from the Swift source", () => {
  expect(SHOWN_KINDS["edge state"]).toEqual([
    "rest",
    "speaking",
    "working",
    "still",
  ]);
  expect(SHOWN_KINDS["capture condition"]).toContain("outOfReach");
  expect(SHOWN_KINDS["phone turn"]).toContain("settings");
});

type Row = StatusRow;
const filled = (green: boolean): Row => ({ green, status: "filled" });
const notBuilt: Row = { green: false, status: "not built" };

test("a shown kind's sync status comes from its design, its view and its worst parity row", () => {
  const of = (
    designed: boolean,
    drawn: boolean,
    rows: Row[] = [filled(true)]
  ) => syncStatusOf({ designed, drawn, rows });
  expect([
    of(true, false),
    of(true, true, [filled(true), notBuilt]),
    of(false, false),
    of(false, true),
    of(true, true, []),
    of(true, true, [filled(true), filled(false)]),
    of(true, true, [filled(true), filled(true)]),
  ]).toEqual([
    "designed, not built",
    "designed, not built",
    "can't show",
    "no design",
    "not compared",
    "differs",
    "matches",
  ]);
});

test("the question preview and App v4 share the recommended answer's order", async () => {
  const { QuestionBlock } = await import(
    join(import.meta.dir, "../docs/design/system/index.js")
  );
  const page = readShownKindPages().find(
    (p) => p.kind === "answer block: question"
  );
  expect(page?.description).toContain("highlighted and drawn last");
  const wire = QuestionBlock(page?.example);
  expect(wire).toContain(">No</button>");
  expect(wire).toContain('class="rec">Yes</button>');
  expect(wire.indexOf(">No</button>")).toBeLessThan(
    wire.indexOf(">Yes</button>")
  );
  const scene = QuestionBlock({
    answers: [{ rec: true, text: "Yes" }, { text: "No" }],
    attrs: 'data-xq="offer"',
    kind: "offer",
  });
  expect(scene).toContain('data-i="1">No</button>');
  expect(scene).toContain('data-i="0" class="rec">Yes</button>');
  expect(scene.indexOf(">No</button>")).toBeLessThan(
    scene.indexOf(">Yes</button>")
  );
});
