import assert from "node:assert/strict";
import { globSync, readFileSync, rmSync, writeFileSync } from "node:fs";

// Blume renders plain .md with Satteri. Expand only our explicit markers in
// the finished pages, including the same .md files used by Copy as Markdown.
function visual(name: string, html: boolean): string {
  const figure = readFileSync(
    new URL(`visuals/${name}.html`, import.meta.url),
    "utf8"
  );
  const description = /aria-label="([^"]+)"/.exec(figure)?.[1];
  assert.ok(
    description !== undefined && description.length > 0,
    `Missing text alternative for ${name}`
  );
  // The drawing keeps past and coming states in the page. Screen readers get its description and its list of beats.
  if (html) {
    return new HTMLRewriter()
      .on("figure.scene > :not(.beats)", {
        element(part) {
          if (part.tagName !== "style")
            part.setAttribute("aria-hidden", "true");
        },
      })
      .transform(figure);
  }
  const list = /<ol class="beats">(.*?)<\/ol>/s.exec(figure)?.[1] ?? "";
  const beats = [...list.matchAll(/<li>(.*?)<\/li>/gs)].map(
    ([, line = ""], i) => `${i + 1}. ${line.replaceAll(/<[^>]+>/g, "")}`
  );
  return beats.length > 0
    ? `${description}\n\n${beats.join("\n")}`
    : description;
}

const scene = new Bun.Transpiler({
  loader: "ts",
  minifyWhitespace: true,
}).transformSync(readFileSync(new URL("scene.ts", import.meta.url), "utf8"));

function privacy(_match: string, heading: string, list: string): string {
  const fields = [...list.matchAll(/<li>([A-Za-z ]+): (.*?)<\/li>/gs)];
  assert.equal(fields.length, 6, "Expected six privacy fields");
  const rows = fields
    .map(
      ([, label = "", body = ""]) =>
        `<div data-field="${label}"><dt>${label}</dt><dd>${body}</dd></div>`
    )
    .join("");
  return `${heading}<dl class="privacy-card">${rows}</dl>`;
}

for (const file of globSync("dist/{**/index.html,**/*.md,llms-full.txt}")) {
  const html = file.endsWith(".html");
  const source = readFileSync(file, "utf8");
  let output = source.replaceAll(
    /<!-- visual: ([a-z-]+) -->/g,
    (_, name: string) => visual(name, html)
  );
  if (html && output.includes('<h2 id="privacy-and-security">')) {
    output = output.replace(
      /(<h2 id="privacy-and-security">.*?<\/h2>\s*)<ul>(.*?)<\/ul>/s,
      privacy
    );
    assert.ok(output.includes('<dl class="privacy-card">'), file);
  }
  if (html && output.includes('class="beats"')) {
    output = output.replace(
      "</body>",
      () => `<script type="module">${scene}</script></body>`
    );
  }
  if (output !== source) writeFileSync(file, output);
}

// Agents get the Markdown address itself: page addresses redirect to a trailing slash, where adding `.md` fails.
const { SITE = "https://hostedbyme.app", DOCS_BASE = "/docs" } = process.env;
const home = `${SITE}${DOCS_BASE}`;
const index = readFileSync("dist/llms.txt", "utf8")
  .replaceAll(/\]\((https:[^)]+)\)/g, (link: string, url: string) => {
    if (!url.startsWith(home) || /\.\w+$/.test(url.slice(home.length)))
      return link;
    return `](${url === home ? `${home}/index` : url}.md)`;
  })
  .replace(/^- \[Page Markdown\].*\n/m, "");
for (const [, path = ""] of index.matchAll(
  new RegExp(`\\(${home}/([^)]+)\\)`, "g")
)) {
  assert.ok(path.length > 0, "Expected Markdown path in llms.txt");
  readFileSync(`dist/${path}`);
}
writeFileSync("dist/llms.txt", index);

// GitHub Pages serves the Markdown mirrors directly, without platform rewrites.
for (const file of globSync(
  "dist/{**/*.mdx,vercel.json,_headers,404.json,404.md}"
))
  rmSync(file);
