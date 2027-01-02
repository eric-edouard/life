import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { Correction } from "../../records/correction";
import { layoutOf, perSection, renderPage } from "../pages/page-format";
import { CORRECTIONS } from "../store/memory-paths";
import { pageBlock, withSpans } from "./index-rows";

test("a Between us line shows the days of its first and latest evidence", () => {
  const was = settings().personal;
  setSettings({ personal: { aboutMe: {}, relationships: {} } });
  try {
    expect(spans()).toContain(
      "agreed to keep money apart. [obs_aaaaaaaaaaaa, obs_bbbbbbbbbbbb] (since 2026-03-01 · last evidence 2026-09-12)"
    );
  } finally {
    setSettings({ personal: was ?? null });
  }
});

const spans = () => {
  const text = renderPage({
    hold: "> Ana.",
    layout: layoutOf("person:ana", true),
    meta: {
      built: "2026-10-18T02:00:00.000Z",
      madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
      name: "Ana",
      page: "person:ana",
      schemaVersion: 1,
      seen: "r",
    },
    owner: [],
    sections: {
      ...perSection(),
      between_us: [
        {
          cites: ["obs_aaaaaaaaaaaa", "obs_bbbbbbbbbbbb"],
          text: "Ana and Jean agreed to keep money apart.",
        },
      ],
    },
    title: "Ana",
  });
  const day: Record<string, string> = {
    obs_aaaaaaaaaaaa: "2026-03-01",
    obs_bbbbbbbbbbbb: "2026-09-12",
  };
  return withSpans(text, (id) => {
    const d = day[id];
    return typeof d === "string" && d !== "" ? [d] : [];
  });
};

// deleted-means-gone (audit 2026-12-19 #2): a page line resting on an observation he deleted leaves at read, before
// the night rebuilds the page; by the observation's id or by the message it was read from.
test("a person or area page shows no line citing an observation he deleted", () => {
  const was = settings().personal;
  setSettings({ personal: { aboutMe: {}, relationships: {} } });
  const db = new Database(":memory:");
  try {
    db.run(
      "create table observations (id text, unit text, channel text, ref text, date text)"
    );
    db.run("create table observation_lines (id text, made_hash text)");
    db.run(
      "insert into observation_lines values ('obs_dddddddddddd', 'dddddddddddddddd')"
    );
    db.run(
      "insert into observations values ('obs_aaaaaaaaaaaa', 'unit_a', 'whatsapp', 'm1', '2026-03-01'), ('obs_bbbbbbbbbbbb', 'unit_b', 'whatsapp', 'm2', '2026-03-02'), ('obs_cccccccccccc', 'unit_c', 'whatsapp', 'm3', '2026-03-03'), ('obs_dddddddddddd', 'unit_d', 'whatsapp', 'm4', '2026-03-04')"
    );
    const text = renderPage({
      hold: "> Ana.",
      layout: layoutOf("person:ana", true),
      meta: {
        built: "2026-10-18T02:00:00.000Z",
        madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
        name: "Ana",
        page: "person:ana",
        schemaVersion: 1,
        seen: "r",
      },
      owner: [],
      sections: {
        ...perSection(),
        between_us: [
          {
            cites: ["obs_aaaaaaaaaaaa"],
            text: "Ana has a made-up health fact.",
          },
          { cites: ["obs_bbbbbbbbbbbb"], text: "Ana quoted a made-up secret." },
          { cites: ["obs_cccccccccccc"], text: "Ana likes kites." },
          // Read from a unit version holding a message he deleted: its other facts went with it.
          { cites: ["obs_dddddddddddd"], text: "Ana named a made-up place." },
        ],
      },
      title: "Ana",
    });
    expect(pageBlock(db, text, "below").join("\n")).toContain("health fact");
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-10-19T11:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: ["dddddddddddddddd"],
        refs: ["obs_aaaaaaaaaaaa", "msg:whatsapp|m2"],
        said: "eeeeeeeeeeeeeeee",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const shown = pageBlock(db, text, "below").join("\n");
    expect(shown).not.toContain("health fact");
    expect(shown).not.toContain("made-up secret");
    expect(shown).not.toContain("made-up place");
    expect(shown).toContain("Ana likes kites.");
  } finally {
    db.close();
    rmSync(CORRECTIONS, { force: true });
    setSettings({ personal: was ?? null });
  }
});
