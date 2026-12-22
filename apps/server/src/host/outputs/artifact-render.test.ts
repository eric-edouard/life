import { describe, expect, test } from "bun:test";

import { ArtifactPreferences } from "../../wire/artifact-wire";
import {
  ArtifactRejectedError,
  compileArtifactDraft,
  offlineLifeTokensCss,
  publicPageHeadersOf,
  publicPageOf,
} from "./artifact-render";

const DEFAULT_PREFS = ArtifactPreferences.parse({});

// 1x1 transparent PNG (synthetic test fixture).
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("artifact-render: offline styling and synthetic consumers", () => {
  test("offlineLifeTokensCss strips remote font imports while preserving Life light/dark tokens", () => {
    const css = offlineLifeTokensCss();
    expect(css).toContain("--bg:");
    expect(css).toContain("--fg:");
    expect(css).toContain("light-dark(");
    expect(css).not.toMatch(/@import/iu);
    expect(css).not.toMatch(/fonts\.googleapis\.com/iu);
  });

  test("compiles a synthetic Markdown trip guide with tables, tasks, inline SVG, local asset, diagram fallback and no scripts allowed", () => {
    const source = [
      "# Kyoto 3-Day Guide",
      "",
      "- [x] Book Shinkansen",
      "- [ ] Reserve tea house",
      "",
      "| Day | Area | Budget |",
      "| --- | --- | --- |",
      "| 1 | Higashiyama | 8,500 JPY |",
      "| 2 | Arashiyama | 6,200 JPY |",
      "",
      "![Map pin](assets/pin.png)",
      "",
      '<svg viewBox="0 0 100 20" width="100" height="20"><rect x="0" y="0" width="80" height="20" fill="currentColor" /></svg>',
      "",
      "```mermaid",
      "graph LR",
      "  Station --> Temple",
      "```",
    ].join("\n");

    const compiled = compileArtifactDraft(
      {
        assets: [
          {
            dataBase64: TINY_PNG_BASE64,
            mime: "image/png",
            path: "assets/pin.png",
          },
        ],
        format: "markdown",
        source,
        title: "Kyoto 3-Day Guide",
      },
      DEFAULT_PREFS
    );

    expect(compiled.wrapperHtml).toContain('sandbox=""');
    expect(compiled.wrapperHtml).toContain("Hosted by me with Life");
    expect(compiled.wrapperHtml).toContain('id="life-t-light"');
    expect(compiled.wrapperHtml).toContain('id="life-t-dark"');
    expect(compiled.wrapperHtml).toContain("prefers-reduced-motion");
    expect(compiled.wrapperHtml).not.toContain("<script");
    expect(compiled.wrapperHtml).not.toContain("fonts.googleapis.com");

    expect(compiled.documentHtml).toContain("script-src 'none'");
    expect(compiled.documentHtml).toContain("<table>");
    expect(compiled.documentHtml).toContain('type="checkbox"');
    expect(compiled.documentHtml).toContain("disabled");
    expect(compiled.documentHtml).toContain("data:image/png;base64,");
    expect(compiled.documentHtml).toContain("<svg");
    expect(compiled.documentHtml).toContain("life-diagram-fallback");
    expect(compiled.documentHtml).toContain("Station --&gt; Temple");
    expect(compiled.warnings.some((w) => w.includes("Diagram block"))).toBe(
      true
    );
  });

  test("respects disabled useLifeTheme, themeSwitch and footer in BOTH inner document and outer wrapper", () => {
    const custom = compileArtifactDraft(
      {
        format: "markdown",
        source: "# Note\n\nPlain content.",
        style: {
          footer: "Prepared for the weekend trip",
          themeSwitch: false,
          useLifeTheme: false,
        },
        title: "Custom Note",
      },
      DEFAULT_PREFS
    );
    expect(custom.wrapperHtml).toContain("Prepared for the weekend trip");
    expect(custom.wrapperHtml).not.toContain("Hosted by me with Life");
    expect(custom.wrapperHtml).not.toContain('id="life-t-dark"');
    expect(custom.documentHtml).not.toContain("--face-rose");
    // Disabling useLifeTheme must not silently inject Life's palette tokens into the wrapper either.
    expect(custom.wrapperHtml).not.toContain("--face-rose");
    expect(custom.wrapperHtml).toContain("--bg: Canvas;");

    const noFooter = compileArtifactDraft(
      {
        format: "markdown",
        source: "# Clean\n\nNo footer.",
        style: { footer: null },
        title: "Clean",
      },
      DEFAULT_PREFS
    );
    expect(noFooter.wrapperHtml).not.toContain("<footer");
    expect(noFooter.wrapperHtml).not.toContain("Hosted by me with Life");
  });

  test("the footer draws Life's wordmark in its own shadow tree, and only for a line that ends on Life", () => {
    const page = publicPageOf("<h1>One</h1>", "Hosted by me with Life");
    expect(page).toContain('<footer><template shadowrootmode="open">');
    expect(page).toContain('aria-label="Hosted by me with Life"');
    expect(page).toContain('fill="currentColor"');
    // A browser without shadow templates still says it.
    expect(page).toContain("</template>Hosted by me with Life</footer>");

    const own = publicPageOf("<h1>One</h1>", "Made for <Ana> & Life itself");
    expect(own).not.toContain("<svg");
    expect(own).not.toContain('role="img"');
    expect(own).toContain("Made for &lt;Ana&gt; &amp; Life itself</p>");
    expect(publicPageOf("<h1>One</h1>", null)).toBe("<h1>One</h1>");
  });

  test("html keeps the author's page as written, behind Life's head", () => {
    const source =
      '<!doctype html><html lang="fr"><body class="full"><canvas id="c"></canvas><button onclick="go()">Go</button><script>if (1 < 2) go();</script></body></html>';
    const compiled = compileArtifactDraft(
      { format: "html", source, title: "Paddle <1>" },
      DEFAULT_PREFS
    );
    expect(compiled.warnings).toEqual([]);
    expect(compiled.documentHtml.endsWith(source)).toBe(true);
    // The policy comes before anything of the author's, so all of it is covered.
    expect(
      compiled.documentHtml.indexOf("Content-Security-Policy")
    ).toBeLessThan(compiled.documentHtml.indexOf(source));
    expect(compiled.documentHtml).toContain("script-src 'unsafe-inline'");
    expect(compiled.documentHtml).toContain("connect-src 'none'");
    expect(compiled.documentHtml).toContain("<title>Paddle &lt;1&gt;</title>");
    // The phone's shipped app opens only this sandbox.
    expect(compiled.wrapperHtml).toContain('sandbox="allow-scripts"');
  });

  test("supplied images go in by path, and each file that will not load is named", () => {
    const compiled = compileArtifactDraft(
      {
        assets: [
          { dataBase64: TINY_PNG_BASE64, mime: "image/png", path: "a/pin.png" },
        ],
        format: "html",
        source: [
          '<img src="./a/pin.png"><img src="a/missing.png"><img src="https://cdn.example.test/x.png">',
          '<script src="//cdn.example.test/lib.js"></script>',
          '<link rel="stylesheet" href="https://fonts.example.test/f.css">',
          "<style>@import url('https://fonts.example.test/g.css'); body { background: url(https://cdn.example.test/bg.png) }</style>",
          '<p style="background:url(https://cdn.example.test/p.png)">x</p>',
          '<a href="https://example.test/">a link is fine</a>',
        ].join("\n"),
        title: "Assets",
      },
      DEFAULT_PREFS
    );
    expect(compiled.documentHtml).toContain('<img src="data:image/png;base64,');
    expect(
      compiled.warnings.map((w) => /^Will not load: (\S+)/u.exec(w)?.[1])
    ).toEqual([
      "a/missing.png",
      "https://cdn.example.test/x.png",
      "//cdn.example.test/lib.js",
      "https://fonts.example.test/f.css",
      "https://fonts.example.test/g.css",
      "https://cdn.example.test/bg.png",
      "https://cdn.example.test/p.png",
    ]);
  });

  test("the public page is sandboxed by its headers, and only html may run scripts", () => {
    const csp = (format: "html" | "markdown") =>
      publicPageHeadersOf({ digest: "d", format })["content-security-policy"];
    expect(csp("html")).toBe(
      "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'none'; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"
    );
    expect(csp("markdown")).toBe(
      "sandbox allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'none'; default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"
    );
    const { "content-security-policy": _, ...rest } = publicPageHeadersOf({
      digest: "d",
      format: "html",
    });
    expect(rest).toEqual({
      "cache-control": "no-store",
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-life-artifact-digest": "d",
      "x-robots-tag": "noindex, nofollow, noarchive",
    });
    expect(publicPageOf("<p>x</p>", null)).toBe("<p>x</p>");
    expect(publicPageOf("<p>x</p>", "<b>me</b>")).toContain(
      "&lt;b&gt;me&lt;/b&gt;</footer>"
    );
  });

  test("refuses an oversized source, an empty asset and two assets on one path", () => {
    const refused = (
      input: Partial<Parameters<typeof compileArtifactDraft>[0]>
    ) => {
      try {
        compileArtifactDraft(
          { format: "markdown", source: "x", title: "T", ...input },
          DEFAULT_PREFS
        );
      } catch (error) {
        return error instanceof ArtifactRejectedError ? error.code : error;
      }
      return undefined;
    };
    const pin = {
      dataBase64: TINY_PNG_BASE64,
      mime: "image/png" as const,
      path: "pin.png",
    };
    expect(refused({ source: "a".repeat(512 * 1024 + 1) })).toBe(
      "source_too_large"
    );
    expect(refused({ assets: [{ ...pin, dataBase64: "=" }] })).toBe(
      "empty_asset"
    );
    expect(refused({ assets: [pin, pin] })).toBe("duplicate_asset");
  });
});
