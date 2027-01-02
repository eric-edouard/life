import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { installPluginFromDir } from "../../plugins/plugin-state";
import { previewVisual } from "./visual-command";
import {
  VISUAL_BRAND_CSS,
  VISUAL_CONTENT_SECURITY_POLICY,
  wrappedVisualOf,
} from "./visual-shell";

const SWIFT = readFileSync(
  join(
    import.meta.dir,
    "../../../../ios/Kit/Sources/LifeWebPreview/RichVisualWebKit.swift"
  ),
  "utf8"
);

/** Swift's multiline literal: its indent is its closing quotes'. */
function swiftText(name: string) {
  const [, body = "", indent = ""] =
    new RegExp(`${name} = """\\n([\\s\\S]*?)\\n( *)"""`).exec(SWIFT) ?? [];
  return body
    .split("\n")
    .map((line) => line.slice(indent.length))
    .join("\n");
}

test("the preview wraps a card in what the phone wraps it in", () => {
  expect(VISUAL_BRAND_CSS).toBe(swiftText("brandCSS"));
  expect(SWIFT).toContain(`"${VISUAL_CONTENT_SECURITY_POLICY}"`);
  const root = (html: string) =>
    /<body>.*<\/body>/.exec(html)?.[0].replace(/\\\(fragment\)/, "CARD");
  expect(root(wrappedVisualOf("CARD", { isDark: true, textScale: 1 }))).toBe(
    root(SWIFT)
  );
});

/** A card whose rules name bare elements, `div` and `body` included: they are for its own rows, never Life's shell. */
const GLOBAL_RULES = `<style>
body{display:flex;color-scheme:light dark}
section{background:rgb(48,48,51);color:white;overflow:hidden;text-align:center;margin:9px 0 16px}
div{display:flex;align-items:center;justify-content:space-evenly}
span{width:98px;font-size:12px}
</style><strong>Two looks for the window</strong>
<section>Night<div><span>Harbour</span><span>Garden</span></div></section>
<section>Day<div><span>Harbour</span><span>Garden</span></div></section>
<p>The left one opens on its own.</p>`;

/** Overlap, a cut with an ellipsis and closed words, each on purpose. */
const MEANT = `<style>
.trip .bar{position:relative;height:90px;background:var(--tile)}
.trip .bar b{position:absolute;inset:0;padding:20px}
.trip .tag{position:absolute;left:0;top:10px;background:rgb(20,90,60);color:white;padding:14px}
.trip .long{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style><section class="trip stack">
<div class="bar"><b>Behind the tag</b><span class="tag">1,240 kr a night</span></div>
<p class="long">A very long line that ends in an ellipsis because the card asks for it to</p>
<div class="grid-2"><div class="tile">Harbour</div><div class="tile">Garden</div></div>
<details><summary>Why</summary><p>Close to the boat.</p></details></section>`;

/** Words that slid onto a tile's own words: the tile is behind both. */
const ON_A_TILE = `<div class="card"><div class="tile">First words here</div><p style="margin-top:-34px">Other words here</p></div>`;

const inTemp = () => mkdtempSync(join(tmpdir(), "life-visual-test-"));

test.skipIf(process.platform !== "darwin")(
  "a card's own rules lay out its rows, and only real faults are named",
  async () => {
    const [own, crushed, meant, onATile, gone] = await Promise.all([
      previewVisual(GLOBAL_RULES, inTemp()),
      // The shell as it was: a plain div the card's own rule also reached.
      previewVisual(`<div>${GLOBAL_RULES}</div>`, inTemp()),
      previewVisual(MEANT, inTemp()),
      previewVisual(ON_A_TILE, inTemp()),
      previewVisual(
        `<p>x</p><script>document.getElementById("life-visual-root").remove()</script>`,
        inTemp()
      ),
    ]);
    expect(own.findings).toEqual([]);
    expect(own.pictures.every((p) => existsSync(p))).toBe(true);
    expect(crushed.findings.join("\n")).toMatch(/words cut off|sideways/);
    expect(meant.findings).toEqual([]);
    expect(onATile.findings.join("\n")).toContain("words over words");
    expect(gone.findings.join("\n")).toContain("removed the whole card");
  },
  60_000
);

test.skipIf(process.platform !== "darwin")(
  "a tap shows another state, and names words that collide or a script that fails there",
  async () => {
    const card = `<button id="next">Next</button><p id="a">First words here</p><p id="b">Other words here</p>
<script>document.getElementById("next").onclick=()=>{document.getElementById("b").style.marginTop="-1.42em";throw new Error("no second page")}</script>`;
    const still = await previewVisual(card, inTemp());
    expect(still.findings).toEqual([]);
    const tapped = (await previewVisual(card, inTemp(), ["#next"])).findings;
    expect(tapped.join("\n")).toContain("words over words");
    expect(tapped.join("\n")).toContain("no second page");
    await expect(previewVisual(card, inTemp(), ["#gone"])).rejects.toThrow(
      "nothing matches #gone"
    );
    await expect(
      previewVisual("<script>while(true){}</script>", inTemp(), [], 1000)
    ).rejects.toThrow("never ends");
  },
  60_000
);

test.skipIf(process.platform !== "darwin")(
  "by hand it draws before his keys and plugins are loaded",
  async () => {
    // A plugin he switched on: any other start reads it, and logs that it is broken.
    const source = inTemp();
    const manifest = {
      capabilities: ["tools"],
      command: ["bun", "none.mjs"],
      id: "card-look",
      name: "Look",
    };
    await Bun.write(join(source, "plugin.json"), JSON.stringify(manifest));
    const state = inTemp();
    installPluginFromDir(source, {
      dir: join(state, "plugins"),
      enabled: true,
    });
    const card = join(source, "card.html");
    await Bun.write(card, "<p>Hello</p>");
    const run = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "../../agent-service/life-entry.ts"),
        "visual",
        card,
      ],
      {
        // As a real start: under `test` the child would take folders of its own.
        env: {
          ...process.env,
          LIFE_OWNER_DATA_DIR: inTemp(),
          LIFE_STATE_DIR: state,
          NODE_ENV: "production",
        },
        stderr: "pipe",
      }
    );
    const [out, err, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("Nothing cut, colliding or wider than the card.");
    expect(existsSync(join(state, "log"))).toBe(false);
  },
  60_000
);
