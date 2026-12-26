import Foundation
import Testing

@testable import ContextMarkdown

private func words(_ runs: [Inline]) -> String { runs.map(\.text).joined() }

@Test func everyBlockOfTheSpecReadsAsItsBlock() throws {
    let blocks = ContextMarkdown.blocks(
        """
        # Top
        Ana asked on **12 Nov** whether you *signed* it.

        ### What I used
        - Your note
          - its date
            - deeper
        1. first
        2. second

        ---

        | Reply | Tone |
        | --- | --- |
        | Yes | Plain |

        ```
        BEGIN:VEVENT
        ```

        <b>raw</b>
        """)
    #expect(blocks.count == 9)
    guard case .heading(1, let top) = blocks[0] else { Issue.record("the top heading"); return }
    #expect(words(top) == "Top")
    guard case .paragraph(let paragraph) = blocks[1] else { Issue.record("a paragraph"); return }
    #expect(paragraph.first { $0.isBold }?.text == "12 Nov")
    #expect(paragraph.first { $0.isItalic }?.text == "signed")
    guard case .heading(3, _) = blocks[2] else { Issue.record("the third-level heading"); return }
    guard case .list(let bullets) = blocks[3] else { Issue.record("a list"); return }
    #expect(bullets.map(\.marker) == ["•"])
    #expect(bullets[0].items.map { words($0.text) } == ["its date", "deeper"], "one level deep, deeper flattens")
    guard case .list(let numbered) = blocks[4] else { Issue.record("an ordered list"); return }
    #expect(numbered.map(\.marker) == ["1.", "2."])
    #expect(blocks[5] == .space)
    guard case .table(let head, let rows) = blocks[6] else { Issue.record("a table"); return }
    #expect(head.map(words) == ["Reply", "Tone"])
    #expect(rows.map { $0.map(words) } == [["Yes", "Plain"]])
    #expect(blocks[7] == .code("BEGIN:VEVENT"))
    #expect(blocks[8] == .paragraph([Inline("<b>raw</b>")]), "HTML shows as its text")
}

@Test(arguments: [
    "> Bonjour, avez-vous signé ?\n*Ana, WhatsApp, 12 Nov*",
    "> Bonjour, avez-vous signé ?\n> *Ana, WhatsApp, 12 Nov*",
    "> Bonjour, avez-vous signé ?\n\n*Ana, WhatsApp, 12 Nov*",
    "> Bonjour, avez-vous signé ?\n>\n> *Ana, WhatsApp, 12 Nov*",
])
func aQuoteKeepsItsSourceLineWhereverItIsWritten(markdown: String) throws {
    let blocks = ContextMarkdown.blocks(markdown)
    #expect(blocks.count == 1)
    guard case .quote(let text, let source) = try #require(blocks.first) else {
        Issue.record("a quote")
        return
    }
    #expect(words(text) == "Bonjour, avez-vous signé ?")
    #expect(words(try #require(source)) == "Ana, WhatsApp, 12 Nov")
}

@Test func anItalicQuoteStaysTheQuoteAndTheLineAfterItIsItsSource() {
    #expect(ContextMarkdown.blocks("> *Approved*") == [.quote([Inline("Approved", isItalic: true)], source: nil)])
    #expect(
        ContextMarkdown.blocks("> *Approved*\n\n*Ana, mail, 3 Nov*")
            == [.quote([Inline("Approved", isItalic: true)], source: [Inline("Ana, mail, 3 Nov")])])
}

@Test func aQuoteWithNoSourceLineHasNone() {
    #expect(ContextMarkdown.blocks("> Just words\n\nThen *more*.").first == .quote([Inline("Just words")], source: nil))
}

@Test func linksAreLifesTheWebOrTheSystemsAndCodeStaysLiteral() throws {
    let blocks = ContextMarkdown.blocks(
        "[Ana's message](life:msg:whatsapp%7Cwhatsapp:155@s.whatsapp.net/M1), [rules](https://example.org/a), "
            + "[call](tel:+15550100), ![slip](https://example.org/slip.png) and `life:matter_aaaaaaaaaaaa`.")
    guard case .paragraph(let runs) = try #require(blocks.first) else { Issue.record("a paragraph"); return }
    let links = runs.compactMap(\.link)
    #expect(
        links == [
            .life(ref: "msg:whatsapp|whatsapp:155@s.whatsapp.net/M1", words: "Ana's message"),
            .web(try #require(URL(string: "https://example.org/a"))),
            .system(try #require(URL(string: "tel:+15550100"))),
            .web(try #require(URL(string: "https://example.org/slip.png"))),
        ])
    #expect(runs.first { $0.text == "slip" }?.link != nil, "an image shows as a link to it")
    let code = try #require(runs.first { $0.isCode })
    #expect(code.text == "life:matter_aaaaaaaaaaaa" && code.link == nil)
}

/// Only Life's things, the web, a call, a mail and Maps open; another app's scheme stays readable text.
@Test func onlyTheSchemesOfDecision81Open() throws {
    #expect(
        ContextLink(destination: "mailto:ana@example.org")
            == .system(try #require(URL(string: "mailto:ana@example.org"))))
    #expect(
        ContextLink(destination: "https://maps.apple.com/?q=cafe")
            == .system(try #require(URL(string: "https://maps.apple.com/?q=cafe"))))
    #expect(ContextLink(destination: "shortcuts://run-shortcut?name=x") == nil)
    // The app's own deep link goes back to the app, never read as a `life:` ref (answer-deep-link-no-ref).
    let deepLink = "life://open?kind=requestForOwner&ref=dec_0123456789ab"
    #expect(ContextLink(destination: deepLink) == .system(try #require(URL(string: deepLink))))
    // Maps' web host opens Maps only over the web: another app's scheme on that host opens nothing.
    #expect(ContextLink(destination: "shortcuts://maps.apple.com/?q=cafe") == nil)
    let blocks = ContextMarkdown.blocks("[Run it](shortcuts://run-shortcut?name=x)")
    #expect(blocks == [.paragraph([Inline("Run it")])], "shown as its words, opening nothing")
}

@Test func aQuoteInsideAListItemOrAQuoteReadsFormattedNeverAsItsSource() throws {
    let blocks = ContextMarkdown.blocks(
        """
        - **Pay Acme** by 2 Dec
          > Please confirm your billing details.
          *[Acme, 1 Dec](life:unit_0000aaaa1111)*
        - **Invoice**
          > \\<td\\>12,50 €\\</td\\>\\
          > \\<td\\>3 Dec\\</td\\>

        > Outer
        > > inner *words*
        """)
    guard case .list(let list) = blocks[0] else { Issue.record("a list"); return }
    let first = list[0].text
    #expect(!words(first).contains(">") && !words(first).contains("*["), "no Markdown source")
    #expect(words(first).contains("Please confirm your billing details."))
    #expect(first.contains { $0.link == .life(ref: "unit_0000aaaa1111", words: "Acme, 1 Dec") })
    #expect(words(list[1].text) == "Invoice\n<td>12,50 €</td>\n<td>3 Dec</td>", "HTML shows as its text")
    guard case .quote(let outer, _) = blocks[1] else { Issue.record("a quote"); return }
    #expect(words(outer) == "Outer\ninner words")
    #expect(outer.contains { $0.isItalic && $0.text == "words" })
}

@Test func aListInAQuoteAndCodeInAListItemReadAsTheirWords() throws {
    let blocks = ContextMarkdown.blocks(
        """
        > Before
        > - first *one*
        > - second

        - Run this:
          ```
          make demo
          ```
        """)
    guard case .quote(let quote, _) = blocks[0] else { Issue.record("a quote"); return }
    #expect(words(quote) == "Before\n• first one\n• second")
    #expect(quote.contains { $0.isItalic && $0.text == "one" })
    guard case .list(let list) = blocks[1] else { Issue.record("a list"); return }
    #expect(words(list[0].text) == "Run this:\nmake demo")
    #expect(list[0].text.contains { $0.isCode && $0.text == "make demo" })
}

@Test func aTableInAQuoteReadsAsRowsOfCells() throws {
    let blocks = ContextMarkdown.blocks(
        """
        > | Item | Amount |
        > | --- | --- |
        > | Rent | 900 € |
        """)
    guard case .quote(let quote, _) = blocks[0] else { Issue.record("a quote"); return }
    #expect(words(quote) == "Item · Amount\nRent · 900 €")
}

// Regression case brought-ask-lead-markdown (his data, docs/evals/cases): a brought ask leads with its card's context,
// which was drawn as plain text, so escaped stars and links showed raw. Drawn as Markdown, as here.
@Test func aBroughtAskLeadReadsAsMarkdownNeverItsSource() throws {
    let blocks = ContextMarkdown.blocks(
        """
        Still yours to do? **Life** sees no sign it is done. Next step: call [Mina](life:person:p_1).

        > The gate code \\*\\*does not work\\*\\* \\[ \\] since 3 Nov

        *mail, 4 Nov*
        """)
    guard case .paragraph(let lead) = blocks.first, case .quote(let quote, let source) = blocks.last else {
        Issue.record("expected a paragraph then a quote, got \(blocks)")
        return
    }
    #expect(blocks.count == 2)
    #expect(lead.first { $0.isBold }?.text == "Life")
    #expect(lead.first { $0.link != nil }?.link == .life(ref: "person:p_1", words: "Mina"))
    #expect(words(quote) == "The gate code **does not work** [ ] since 3 Nov")
    #expect(!quote.contains { $0.isBold })
    #expect(source.map(words) == "mail, 4 Nov")
}

@Test func strikethroughAndNestedInlineStylesParseCleanly() {
    #expect(
        ContextMarkdown.blocks("Keep ~~old~~ and ***both***.")
            == [
                .paragraph([
                    Inline("Keep "),
                    Inline("old", isStrikethrough: true),
                    Inline(" and "),
                    Inline("both", isBold: true, isItalic: true),
                    Inline("."),
                ])
            ])
}

/// A quote's source line names its channel by an icon: a mail by its message ref, a chat or a recording by its words.
@Test func aQuoteSourceTakesItsChannelFromItsMessageElseItsWords() throws {
    let mail = QuoteSource([Inline("Relay Co, Mail, 7 Dec", link: .life(ref: "msg:mail|mail:x@example.com", words: ""))]
    )
    #expect(mail.channel == .mail && mail.link != nil && mail.words == "Relay Co, Mail, 7 Dec")
    #expect(QuoteSource([Inline("whatsapp, 7 Sep")]).channel == .chat)
    #expect(QuoteSource([Inline("an episode, 2 Dec")]).channel == .heard)
    #expect(QuoteSource([Inline("7 Dec")]).link == nil && QuoteSource([Inline("7 Dec")]).channel == nil)
}

@Test func artifactPreviewLinksParseAsReachableLifeRefs() throws {
    let ref = "artifact:art_0123456789abcdef/rev_fedcba9876543210"
    let blocks = ContextMarkdown.blocks(
        "Open [Lisbon Weekend](life:\(ref)) or [Split \\[Draft\\]](life:\(ref))."
    )
    guard case .paragraph(let runs) = try #require(blocks.first) else {
        Issue.record("expected paragraph")
        return
    }
    let links = runs.compactMap(\.link)
    #expect(
        links == [
            .life(ref: ref, words: "Lisbon Weekend"),
            .life(ref: ref, words: "Split [Draft]"),
        ]
    )
}

@Test func copiedWebLinksKeepTheirAddress() {
    #expect(
        ContextMarkdown.plainText("Here: [the **Q3** plan](https://example.com/q3), or https://example.com/q4")
            == "Here: the Q3 plan (https://example.com/q3), or https://example.com/q4")
    // A file's name ends its address, and is not the address.
    #expect(
        ContextMarkdown.plainText("[report.pdf](https://example.com/report.pdf)")
            == "report.pdf (https://example.com/report.pdf)")
}

@Test func copiedWordsCarryNoMarkdownMarks() {
    let copied = ContextMarkdown.plainText(
        "# Friday works\n\nAsk **Lena** about [the flat](life:card/a).\n\n1. Call\n2. Pay\n   - Cash\n\n> See you there\n\n*Lena, chat, 4 Nov*\n\n| Day | Time |\n|---|---|\n| Fri | 10:00 |"
    )
    #expect(
        copied
            == "Friday works\n\nAsk Lena about the flat.\n\n1. Call\n2. Pay\n  • Cash\n\nSee you there\nLena, chat, 4 Nov\n\nDay\tTime\nFri\t10:00"
    )
}

// Regression case numbered-groups-in-one-block: an answer of 23 Dec 2026 numbered 1 to 15 under four bold lines, no blank
// line after them; the groups that did not start at 1 were drawn as one paragraph.
@Test(arguments: ["\n", "\r\n"])
func aNumberedListUnderALineOfWordsIsAListWhateverItsFirstNumber(newline: String) {
    let blocks = ContextMarkdown.blocks(
        """
        **Messages**
        1. Ask first.
        2. Keep it short.

        **Never ask about**
        3. Parcels.
           - Not even late ones
        4. The weather.
        **Travel**
        10) Window seat.
        11) No night buses.
        """.replacingOccurrences(of: "\n", with: newline))
    let lists = blocks.compactMap { block in if case .list(let items) = block { items } else { nil } }
    #expect(lists.map { $0.map(\.marker) }.first == ["1.", "2."])
    #expect(lists.flatMap { $0.map(\.marker) } == ["1.", "2.", "3.", "4.", "10.", "11."])
    #expect(lists.flatMap { $0 }.flatMap(\.items).map { words($0.text) } == ["Not even late ones"])
}

@Test func aNumberInsideWordsOrCodeStartsNoList() {
    #expect(ContextMarkdown.blocks("It costs\n4.50 now") == [.paragraph([Inline("It costs\n4.50 now")])])
    #expect(ContextMarkdown.blocks("```\nsteps\n4. go\n```") == [.code("steps\n4. go")])
    #expect(ContextMarkdown.blocks("Born in\n1987. Then more") == [.paragraph([Inline("Born in\n1987. Then more")])])
}

@Test func linesTheAgentBrokeStayBroken() {
    #expect(
        ContextMarkdown.blocks("**Cafe Lua**\n12 Harbour Road<br>Open late")
            == [.paragraph([Inline("Cafe Lua", isBold: true), Inline("\n12 Harbour Road\nOpen late")])])
}

@Test func aTaskListShowsWhatIsDone() {
    guard case .list(let items)? = ContextMarkdown.blocks("- [x] Tickets\n- [ ] Hotel\n- Plain").first else {
        Issue.record("a list")
        return
    }
    #expect(items.map(\.marker) == ["☑", "☐", "•"])
    #expect(items.map { words($0.text) } == ["Tickets", "Hotel", "Plain"])
}

@Test func requestSectionsKeepPeopleAndNestedActionsInTheirNumberedStep() throws {
    let blocks = ContextMarkdown.blocks(
        """
        ## Who needs a reply?

        1. **[Mina](life:person:p_1)** confirmed.
           - Review [the plan](https://example.org/plan).
        2. [Lee](life:person:p_2) is waiting.
        """)
    guard blocks.count == 2, case .heading(level: 2, _) = blocks[0], case .list(let steps) = blocks[1] else {
        Issue.record("Expected a heading and one numbered list")
        return
    }
    #expect(steps.map(\.marker) == ["1.", "2."])
    #expect(
        steps.flatMap(\.text).compactMap(\.link) == [
            .life(ref: "person:p_1", words: "Mina"), .life(ref: "person:p_2", words: "Lee"),
        ])
    let first = try #require(steps.first)
    #expect(first.text.first?.isBold == true)
    #expect(first.items.flatMap(\.text).compactMap(\.link).count == 1)
}

/// CommonMark reads `[x]: y` as a link's address and draws nothing.
@Test func aNameInBracketsAndWhatFollowsItAreNeverLost() throws {
    #expect(ContextMarkdown.blocks("[Ana]: ok") == [.paragraph([Inline("[Ana]: ok")])])
    #expect(ContextMarkdown.plainText("[Ana]: ok") == "[Ana]: ok")
    #expect(
        ContextMarkdown.blocks("> [Ana]: ok\n\n*Ana, mail*")
            == [.quote([Inline("[Ana]: ok")], source: [Inline("Ana, mail")])])
    #expect(
        ContextMarkdown.blocks("- [Ana]: ok")
            == [.list([ContextListItem(marker: "•", text: [Inline("[Ana]: ok")], items: [])])])
    #expect(
        ContextMarkdown.blocks("[Ana] came.\n\n[Ana]: ok")
            == [.paragraph([Inline("[Ana] came.")]), .paragraph([Inline("[Ana]: ok")])])
    let sources = ContextMarkdown.blocks("Sources:\n\n[1]: https://a.test/lease\n[2]: https://a.test/bill")
    #expect(sources.count == 2)
    guard case .paragraph(let head) = sources[0], case .paragraph(let body) = sources[1] else {
        Issue.record("expected two paragraphs, got \(sources)")
        return
    }
    #expect(words(head) == "Sources:")
    #expect(words(body) == "[1]: https://a.test/lease\n[2]: https://a.test/bill")
    // One a link opens by has done its work.
    #expect(
        ContextMarkdown.blocks("Read [the lease][1]\n\n[1]: https://a.test/lease")
            == [
                .paragraph([
                    Inline("Read "),
                    Inline("the lease", link: .web(try #require(URL(string: "https://a.test/lease")))),
                ])
            ])
    #expect(ContextMarkdown.blocks("```\n[Ana]: ok\n```") == [.code("[Ana]: ok")])
}

@Test func aLinkWithNoWordsShowsItsAddress() throws {
    let url = try #require(URL(string: "https://a.test/x"))
    for label in ["", " "] {
        #expect(
            ContextMarkdown.blocks("[\(label)](https://a.test/x)")
                == [.paragraph([Inline("https://a.test/x", link: .web(url))])])
    }
}

@Test func bareWebAddressOnItsOwnLineOpensAsOneLink() throws {
    let address = "https://pages.example.org/p/0123456789abcdef0123456789abcdef"
    let answer = "Share this link:\n\(address)\n\nMore details."
    guard case .paragraph(let runs) = ContextMarkdown.blocks(answer).first else {
        Issue.record("Missing answer paragraph")
        return
    }
    let url = try #require(URL(string: address))
    #expect(runs == [Inline("Share this link:\n"), Inline(address, link: .web(url))])
    #expect(ContextMarkdown.plainText(answer) == answer)
}

@Test func bareLinksKeepEmphasisAndExcludePunctuationCodeAndLinkLabels() throws {
    let address = "https://example.org/a?q=1&b=2"
    let answer = "🔗 **\(address)**, http://example.org/b. `\(address)` [\(address)](file:///tmp)"
    guard case .paragraph(let runs) = ContextMarkdown.blocks(answer).first else {
        Issue.record("Missing answer paragraph")
        return
    }
    let links = runs.filter { $0.link != nil }
    #expect(links.map(\.text) == [address, "http://example.org/b"])
    #expect(links.first?.isBold == true)
    #expect(words(runs) == "🔗 \(address), http://example.org/b. \(address) \(address)")
}
