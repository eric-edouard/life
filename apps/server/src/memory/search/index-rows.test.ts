import { expect, test } from "bun:test";
import { setSettings, settings } from "../../core/settings";
import { layoutOf, perSection, renderPage } from "../pages/page-format";
import { withSpans } from "./index-rows";

test("a Between us line shows the days of its first and latest evidence", () => {
  const was = settings().personal;
  setSettings({ personal: { aboutMe: {}, relationships: {} } });
  try {
    spans();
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
  expect(withSpans(text, (id) => (day[id] ? [day[id]] : []))).toContain(
    "agreed to keep money apart. [obs_aaaaaaaaaaaa, obs_bbbbbbbbbbbb] (since 2026-03-01 · last evidence 2026-09-12)"
  );
};
