import { describe, expect, it, setSystemTime } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeGog, got, ME, T0 } from "../../test-data/gmail-fake";
import { readGmail } from "./gmail-archive";
import { gmailCopier } from "./gmail-copy";
import { mailWordsOf } from "./mail-mime";

const CSS_REPEATS = 500;
const DEEP_BLOCKQUOTE_DEPTH = 4000;
const EPOCH = new Date(0);

const fakeHtmlGog = (
  subject: string,
  body: string
): ReturnType<typeof fakeGog> => {
  const g = fakeGog();
  g.live.set(ME, ["g-html"]);
  g.messages.set(
    "g-html",
    got("g-html", {
      body,
      headers: { from: "booking@airline.example", subject, to: ME },
    })
  );
  return g;
};

const readArchivedHtmlGmail = async (
  subject: string,
  body: string
): Promise<string> => {
  setSystemTime(new Date(T0));
  const archive = await mkdtemp(join(tmpdir(), "gmail-html-"));
  try {
    await gmailCopier({
      accounts: () => [ME],
      archive,
      run: fakeHtmlGog(subject, body).run,
    })();
    return readGmail(EPOCH, undefined, { archive })[0]?.text ?? "";
  } finally {
    setSystemTime();
    await rm(archive, { force: true, recursive: true });
  }
};

describe("mailWordsOf HTML stripping (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("strips style blocks, body html comments with nested tags, and html tags", () => {
    const css = ".x { color: #000; padding: 4px; }\n".repeat(CSS_REPEATS);
    const html = `<!doctype html><html><head><style>${css}</style></head><body><!--[if mso]><table><tr><td>hidden-mso</td></tr></table><![endif]--><div><p>Booking code: AB12CD</p><p>Flight LH 773 · 23:30 BKK &rarr; MUC</p></div></body></html>`;

    const words = mailWordsOf(html);

    expect(words).toContain("Booking code: AB12CD");
    expect(words).toContain("Flight LH 773");
    expect(words).not.toContain(".x { color:");
    expect(words).not.toContain("hidden-mso");
  });

  it("normalizes block, inline, and multiline HTML without leaking quoted HTML", () => {
    expect(mailWordsOf("<p>One &amp; two</p><p>Next</p>")).toBe(
      "One & two\nNext"
    );
    expect(
      mailWordsOf("<strong>Booking &amp; details</strong><!-- hidden -->")
    ).toBe("Booking & details");
    expect(
      mailWordsOf("<p>Confirmed</p>\n  > <div>old<br>cancelled</div>")
    ).toBe("Confirmed");
    expect(
      mailWordsOf('<div\n  class="booking"\n>Booking code: ZX98YW</div>')
    ).toBe("Booking code: ZX98YW");
    expect(mailWordsOf("<div\n>Booking code: ZX98YW</div>")).toBe(
      "Booking code: ZX98YW"
    );
    expect(
      mailWordsOf(
        [
          "<div>Confirmed</div>",
          "<div class=gmail_quote>old</div",
          "><div>Flight two</div>",
        ].join("\n")
      )
    ).toBe(["Confirmed", "Flight two"].join("\n"));
  });
});

describe("mailWordsOf HTML quotes (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("strips quoted HTML reply containers with unquoted attributes and commented tags while keeping forwards", () => {
    expect(
      mailWordsOf(
        '<div>Confirmed</div><div class="gmail_quote"><blockquote class="gmail_quote">cancelled</blockquote></div>'
      )
    ).toBe("Confirmed");
    expect(
      mailWordsOf(
        "<div>Confirmed</div><blockquote type=cite>cancelled</blockquote><div class=gmail_quote>old</div>"
      )
    ).toBe("Confirmed");
    expect(
      mailWordsOf(
        '<div>Confirmed</div><div class="gmail_quote">old<!-- <div> -->cancelled</div><div>New booking ZX98YW</div>'
      )
    ).toBe("Confirmed\nNew booking ZX98YW");
    expect(
      mailWordsOf(
        '<div>Confirmed</div><div class="gmail_quote">old<!-- </div> -->cancelled</div><div>New booking ZX98YW</div>'
      )
    ).toBe("Confirmed\nNew booking ZX98YW");
    expect(
      mailWordsOf(
        "<div>Confirmed</div><div class=gmail_quote>\nOn Monday Sam wrote:\nold</div><div>New booking ZX98YW</div>"
      )
    ).toBe("Confirmed\nNew booking ZX98YW");
    expect(
      mailWordsOf(
        [
          "<div>",
          "Confirmed\nOn Monday Sam wrote:\n",
          "<blockquote type=cite>old</blockquote>",
          "<div>Flight one</div>",
          "</div>",
        ].join("")
      )
    ).toBe(["Confirmed", "Flight one"].join("\n"));
  });
});

describe("mailWordsOf HTML attributions and hidden comments (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("strips formatted English and French sibling attributions and ignores reply separators in HTML comments", () => {
    expect(
      mailWordsOf(
        [
          "<div>Confirmed</div><div>On Monday <b>Sam</b> wrote:</div>",
          "<blockquote type=cite>old</blockquote>",
          "<div>New booking ZX98YW</div>",
        ].join("\n")
      )
    ).toBe("Confirmed\nNew booking ZX98YW");
    expect(
      mailWordsOf(
        [
          "<div>Bon pour moi</div>",
          '<div>Le lundi <a href="mailto:sam@example.org">Sam</a> a &eacute;crit :</div>',
          "<blockquote type=cite>ancien</blockquote>",
          "<div>Vol 1234</div>",
        ].join("\n")
      )
    ).toBe("Bon pour moi\nVol 1234");
    expect(
      mailWordsOf(
        [
          "<div>New</div><div>Le lundi Sam a <b>&eacute;crit</b> :</div>",
          "<blockquote>old</blockquote>",
          "<div>More new</div>",
        ].join("")
      )
    ).toBe("New\nMore new");
    expect(
      mailWordsOf(
        [
          "<div>New</div>",
          "<blockquote>",
          "Advice",
          "<div class=gmail_quote>old</div>",
          "</blockquote>",
          "<div>More new</div>",
        ].join("")
      )
    ).toBe("New\nAdvice\nMore new");
    const hidden = "<!--\n-----Original Message-----\n-->";
    expect(mailWordsOf(`<html><body>${hidden}Booking 1234</body></html>`)).toBe(
      "Booking 1234"
    );
  });
});

describe("mailWordsOf deep nesting (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("handles thousands of nested blockquotes and unclosed paragraphs in linear time", () => {
    const longLead = `On ${"a".repeat(DEEP_BLOCKQUOTE_DEPTH)} `;
    const deep = `${longLead}${"<blockquote>".repeat(DEEP_BLOCKQUOTE_DEPTH)}Booking 1234${"</blockquote>".repeat(DEEP_BLOCKQUOTE_DEPTH)}`;
    expect(mailWordsOf(deep)).toContain("Booking 1234");
    const unclosed = "<p>Line item ".repeat(DEEP_BLOCKQUOTE_DEPTH);
    expect(mailWordsOf(unclosed)).not.toContain("<p>");
    expect(mailWordsOf(unclosed)).toContain("Line item");
    const nestedFwd = `${'<div class="gmail_quote">'.repeat(DEEP_BLOCKQUOTE_DEPTH)}---------- Forwarded message ---------<br>Flight one${"</div>".repeat(DEEP_BLOCKQUOTE_DEPTH)}`;
    expect(mailWordsOf(nestedFwd)).toContain("Flight one");
    const blankSpans = `<div>FYI</div><div class="gmail_quote">${"<span>&nbsp;</span>".repeat(DEEP_BLOCKQUOTE_DEPTH)}---------- Forwarded message ---------<br>Flight two</div>`;
    expect(mailWordsOf(blankSpans)).toContain("Flight two");
  });
});

describe("mailWordsOf wrapped headers and attr angles (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("preserves forwards with long styles, wrapped headers, blank nbsp blocks, and quoted attr angles", () => {
    const style = `style="color:#111;${"margin:0;".repeat(CSS_REPEATS)}"`;
    const en = `<div>FYI</div><div class="gmail_quote"><div ${style}>---------- Forwarded\nmessage ---------</div><div>Flight one</div></div>`;
    const fr = [
      '<div>FYI</div><div class="gmail_quote">',
      "<div>&nbsp;</div>",
      `<div ${style}>---------- Message transf`,
      "&eacute;",
      "r",
      "&eacute;",
      "\n---------</div><div>Flight two</div></div>",
    ].join("");
    expect(mailWordsOf(en)).toContain("Flight one");
    expect(mailWordsOf(fr)).toContain("Flight two");
    expect(
      mailWordsOf(
        "<div>FYI</div><div>Begin forwarded\nmessage:</div><blockquote type=cite>Flight 123</blockquote>"
      )
    ).toContain("Flight 123");
    expect(
      mailWordsOf(
        [
          "<div>FYI</div><div>D&eacute;but du message\nr&eacute;exp&eacute;di&eacute; :</div>",
          "<blockquote type=cite>Flight 456</blockquote>",
        ].join("")
      )
    ).toContain("Flight 456");
    expect(
      mailWordsOf(
        '<div>New</div><div data-class="gmail_quote">Flight three</div><div>More</div>'
      )
    ).toBe("New\nFlight three\nMore");
    expect(
      mailWordsOf(
        '<div>New</div><div title="a > b" class=gmail_quote>Cancelled</div><div>More</div>'
      )
    ).toBe("New\nMore");
  });
});

describe("mailWordsOf wrapped attributions (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("strips wrapped and div-wrapped reply attributions without losing subsequent content", () => {
    expect(
      mailWordsOf(
        [
          "<div>Confirmed</div><div>On Monday\nSam wrote:</div>",
          "<blockquote type=cite>old</blockquote>",
          "<div>Flight 789</div>",
        ].join("")
      )
    ).toBe(["Confirmed", "Flight 789"].join("\n"));
    expect(
      mailWordsOf(
        [
          "<div>Confirmed</div><div>On Monday Sam wrote:</div>",
          "<div dir=ltr><blockquote type=cite>old</blockquote></div>",
          "<div>Flight 789</div>",
        ].join("")
      )
    ).toBe(["Confirmed", "Flight 789"].join("\n"));
  });
});

describe("mailWordsOf HTML forwards (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("keeps English and French forwarded bodies inside or after forwarding headers", () => {
    expect(
      mailWordsOf(
        '<div>FYI</div><div class="gmail_quote"><div>---------- <b>Forwarded message</b> ---------</div><div>The plan</div></div>'
      )
    ).toContain("The plan");
    expect(
      mailWordsOf(
        [
          '<div>FYI</div><div class="gmail_quote">',
          "<div>---------- Message <b>transf",
          "&eacute;",
          "r",
          "&eacute;",
          "</b> ---------</div>",
          "<div>Flight 1234</div><div class=gmail_quote>nested old</div></div>",
        ].join("")
      )
    ).toBe("FYI\n---------- Message transféré ---------\nFlight 1234");
    expect(
      mailWordsOf(
        [
          "<div>FYI</div><div>Begin forwarded message:</div>",
          "<blockquote type=cite><div>Flight details 1234</div></blockquote>",
        ].join("\n")
      )
    ).toContain("Flight details 1234");
    expect(
      mailWordsOf(
        [
          "<div>FYI</div><div>Début du message réexpédié :</div>",
          "<blockquote type=cite><div>Flight details 1234</div></blockquote>",
        ].join("\n")
      )
    ).toContain("Flight details 1234");
    expect(
      mailWordsOf(
        [
          "<div>Confirmed</div><div>On Monday Sam wrote:</div>",
          "<blockquote type=cite><div>Begin forwarded message:</div>",
          "<div>Cancelled</div>",
          "</blockquote>",
          "<div>Flight two</div>",
        ].join("\n")
      )
    ).toBe(["Confirmed", "Flight two"].join("\n"));
  });
});

describe("mailWordsOf plain text (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("preserves plain-text angle-bracket addresses and comparisons even with indented quoted HTML", () => {
    expect(
      mailWordsOf("Contact <head@example.org> or <sales@example.org>")
    ).toBe("Contact <head@example.org> or <sales@example.org>");
    expect(
      mailWordsOf(
        "a < b\n\nOn Thu, 10 Dec 2026 at 10:00, Sam wrote:\n> <div>Try here</div>"
      )
    ).toBe("a < b");
    expect(
      mailWordsOf("Update\nPlease send <sales@example.org>\n  > <div>old</div>")
    ).toBe("Update\nPlease send <sales@example.org>");
    expect(mailWordsOf("Please set type=cite for <sales@example.org>")).toBe(
      "Please set type=cite for <sales@example.org>"
    );
  });
});

describe("readGmail HTML normalization (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("reads HTML-only archived Gmail messages without raw CSS, body comments, or subject corruption", async () => {
    const css = ".hdr { margin: 0; font-size: 12px; }\n".repeat(CSS_REPEATS);
    const html = `<!doctype html><html><head><style>${css}</style></head><body><!-- <span>hidden-comment</span> --><p>Booking code: ZX98YW</p><p>Departs 22 Dec 23:30</p></body></html>`;

    const text = await readArchivedHtmlGmail(
      "Booking confirmation ZX98YW",
      html
    );
    expect(text).toContain("Booking code: ZX98YW");
    expect(text).toContain("Departs 22 Dec 23:30");
    expect(text).not.toContain(".hdr { margin:");
    expect(text).not.toContain("hidden-comment");

    const invoice = await readArchivedHtmlGmail(
      "Invoice <ref-123> ",
      "<html> <body> <p>Payment due</p> </body> </html>"
    );
    expect(invoice).toBe("Invoice <ref-123>\nPayment due");
  });
});
