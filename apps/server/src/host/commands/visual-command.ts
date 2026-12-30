import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Command } from "commander";

import dmSans from "../../../../../assets/fonts/DMSans.ttf" with { type: "file" };
import { BLOCKS } from "../../wire/answer-blocks";
import type { ExitSlot } from "./cli-output";
import { refusingCommand, setExit } from "./cli-output";
import { findingsIn } from "./visual-findings";
import { VISUAL_BRAND_CSS, wrappedVisualOf } from "./visual-shell";

/** A card's drawing area, from an old phone's thread to a wide one. */
const CARD_WIDTHS = [250, 300, 340, 390];
/** Two pictures cover both themes and both ends of the phone's text size (`RichVisualHeights.textScale`'s largest). */
const SHEETS = [
  { isDark: true, name: "at normal text", textScale: 1 },
  { isDark: false, name: "at the largest text", textScale: 1.4 },
];
const GAP = 24;
const LABEL = 28;
/** Lets a tap's own transition end before the picture. */
const SETTLE_MS = 700;
/** A drawing takes about two seconds; past this its script never ends. */
const HUNG_MS = 20_000;

const ERRORS = `<script>{
const all=new Set();const say=(e)=>{all.add(String(e));document.documentElement.dataset.lifeErrors=[...all].join("; ")};
addEventListener("error",(e)=>say(e.message));addEventListener("unhandledrejection",(e)=>say(e.reason))}</script>
`;

/** The card as its own page. */
function cardPageOf(fragment: string, sheet: (typeof SHEETS)[number]) {
  const font = Buffer.from(readFileSync(dmSans)).toString("base64");
  return wrappedVisualOf(fragment, {
    ...sheet,
    fontFaceCss: `@font-face{font-family:'DM Sans';src:url('data:font/ttf;base64,${font}') format('truetype');font-weight:200 800;font-style:normal;}`,
    head: ERRORS,
  });
}

/** One page holding the card at each width, each in its own frame: its media queries and `vw` see the card's width. */
const sheetOf = (sheet: (typeof SHEETS)[number]) =>
  `<!doctype html><html data-theme="${sheet.isDark ? "dark" : "light"}"><meta charset="utf-8"><style>
${VISUAL_BRAND_CSS}
html{background:var(--bg)}
main{padding:${GAP}px;display:flex;gap:${GAP}px;align-items:start;width:max-content;font-size:13px;color:var(--muted)}
figure{margin:0}figcaption{height:${LABEL}px}iframe{border:0;display:block}
</style><main>${CARD_WIDTHS.map(
    (w) =>
      `<figure><figcaption>${w} ${sheet.name}</figcaption><iframe src="/card" style="width:${w}px;height:460px"></iframe></figure>`
  ).join("")}</main></html>`;

/** Draws `fragment` as a card would, after tapping `taps` in order; answers the pictures and what looks wrong in them. */
export async function previewVisual(
  fragment: string,
  dir: string,
  taps: readonly string[] = [],
  hungMs = HUNG_MS
) {
  const pictures: string[] = [];
  /** Each finding once, with every size it shows at. */
  const findings = new Map<string, string[]>();
  const width = CARD_WIDTHS.reduce((sum, w) => sum + w + GAP, GAP);
  for (const sheet of SHEETS) {
    const name = sheet.isDark ? "dark" : "light-large-text";
    // Served, not `srcdoc` or a file: there the browser hides what a card's script said when it failed.
    using page = Bun.serve({
      fetch: ({ url }) =>
        new Response(
          url.endsWith("/card") ? cardPageOf(fragment, sheet) : sheetOf(sheet),
          { headers: { "content-type": "text/html" } }
        ),
      hostname: "127.0.0.1",
      port: 0,
    });
    await using view = new Bun.WebView({ height: 800, width });
    const drawn = async () => {
      await view.navigate(page.url.href);
      return await view.evaluate<{
        found: string[][];
        height: number;
      }>(`(async () => {
      const findingsIn = ${findingsIn.toString()};
      const frames = [...document.querySelectorAll("iframe")];
      await Promise.all(frames.map((f) => f.contentDocument.fonts.ready));
      const missing = [];
      for (const tap of ${JSON.stringify(taps)}) {
        for (const f of frames) {
          const target = f.contentDocument.querySelector(tap);
          if (target) target.click(); else missing.push(tap);
        }
        await new Promise((r) => setTimeout(r, ${SETTLE_MS}));
      }
      if (missing.length) throw new Error("nothing matches " + missing[0]);
      const rootOf = (f) => f.contentDocument.getElementById("life-visual-root");
      for (const f of frames) f.style.height = Math.ceil(rootOf(f)?.getBoundingClientRect().height ?? 100) + "px";
      await new Promise((r) => setTimeout(r, ${SETTLE_MS}));
      return { found: frames.map((f) => findingsIn(f.contentDocument)), height: document.body.getBoundingClientRect().height };
    })()`);
    };
    const { found, height } = await Promise.race([
      drawn(),
      Bun.sleep(hungMs).then(() => {
        throw new Error(
          "its script never ends: the card would show its fallback words"
        );
      }),
    ]);
    await view.resize(width, Math.min(Math.ceil(height), 4000));
    const picture = join(dir, `${name}.png`);
    await Bun.write(picture, await view.screenshot());
    pictures.push(picture);
    for (const [i, all] of found.entries()) {
      for (const f of new Set(all)) {
        findings.set(f, [
          ...(findings.get(f) ?? []),
          `${CARD_WIDTHS[i]} ${sheet.name}`,
        ]);
      }
    }
  }
  return {
    findings: [...findings].map(([f, sizes]) => `${f} (${sizes.join("; ")})`),
    pictures,
  };
}

/**
 * Builds `life visual <file>`: a card's drawing as his phone will lay it out, at each card width, before it is asked. It
 * reads nothing of his, sends nothing and refuses only what the card itself would refuse.
 */
export function buildVisualCommand(slot: ExitSlot): Command {
  return new Command("visual")
    .description(
      "Draw a card's visual as the phone will, at 250 to 390 wide and at the largest text, and say what looks wrong"
    )
    .argument("<file>", "the visual's `html`: the fragment alone")
    .option(
      "--tap <selector...>",
      "tap these first, in order, to see another state"
    )
    .action(
      setExit(slot, (file: string, opts: { tap?: string[] }) =>
        refusingCommand(async () => {
          const html = BLOCKS.visual.body.shape.html.parse(
            readFileSync(resolve(file), "utf8")
          );
          const dir = mkdtempSync(join(tmpdir(), "life-visual-"));
          const { findings, pictures } = await previewVisual(
            html,
            dir,
            opts.tap
          );
          const checks =
            findings.length > 0
              ? `Check these in the pictures; what you meant is fine:\n${findings.join("\n")}`
              : "Nothing cut, colliding or wider than the card.";
          process.stdout.write(
            `Look at both before asking:\n${pictures.join("\n")}\n\n${checks}\n`
          );
          return 0;
        })
      )
    );
}
