package com.ericedouard.life.ui

import com.ericedouard.life.R
import com.ericedouard.life.ui.MarkdownBlock.CodeLines
import com.ericedouard.life.ui.MarkdownBlock.Items
import com.ericedouard.life.ui.MarkdownBlock.Quote
import com.ericedouard.life.ui.MarkdownBlock.Space
import com.ericedouard.life.ui.MarkdownBlock.Table
import com.ericedouard.life.ui.MarkdownBlock.Title
import com.ericedouard.life.ui.MarkdownBlock.Words
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's cases (`ContextMarkdownTests.swift`), on the same words: change both or say why not. */
class MarkdownTest {
    private fun words(runs: List<Inline>) = runs.joinToString("") { it.text }
    private fun words(text: String) = Words(listOf(Inline(text)))
    private fun lists(markdown: String) = Markdown.blocks(markdown).filterIsInstance<Items>().map { it.items }

    @Test fun everyBlockReadsAsItsBlock() {
        val blocks = Markdown.blocks(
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
            """.trimIndent(),
        )
        assertEquals(9, blocks.size)
        assertEquals(Title(1, listOf(Inline("Top"))), blocks[0])
        val paragraph = (blocks[1] as Words).words
        assertEquals("12 Nov", paragraph.first { it.isBold }.text)
        assertEquals("signed", paragraph.first { it.isItalic }.text)
        assertEquals(3, (blocks[2] as Title).level)
        val bullets = (blocks[3] as Items).items
        assertEquals(listOf("•"), bullets.map { it.marker })
        assertEquals("one level deep, deeper flattens", listOf("its date", "deeper"), bullets[0].items.map { words(it.words) })
        assertEquals(listOf("1.", "2."), (blocks[4] as Items).items.map { it.marker })
        assertEquals(Space, blocks[5])
        val table = blocks[6] as Table
        assertEquals(listOf("Reply", "Tone"), table.head.map(::words))
        assertEquals(listOf(listOf("Yes", "Plain")), table.rows.map { it.map(::words) })
        assertEquals(CodeLines("BEGIN:VEVENT"), blocks[7])
        assertEquals("HTML shows as its text", words("<b>raw</b>"), blocks[8])
    }

    /** Never run, never fetched: a page's own marks are words, with Markdown still read among them. */
    @Test fun htmlIsItsTextWhateverItIs() {
        for (html in listOf("<script>alert(1)</script>", "<iframe src=\"https://a.test\"></iframe>", "<!-- note -->", "<img src=x onerror=y>")) {
            assertEquals(html, words((Markdown.blocks(html).single() as Words).words))
        }
        assertEquals(listOf(Words(listOf(Inline("<div>\n"), Inline("Cafe", isBold = true), Inline("\n</div>")))), Markdown.blocks("<div>\n**Cafe**\n</div>"))
    }

    @Test fun aQuoteKeepsItsSourceLineWhereverItIsWritten() {
        for (markdown in listOf(
            "> Bonjour, avez-vous signé ?\n*Ana, WhatsApp, 12 Nov*",
            "> Bonjour, avez-vous signé ?\n> *Ana, WhatsApp, 12 Nov*",
            "> Bonjour, avez-vous signé ?\n\n*Ana, WhatsApp, 12 Nov*",
            "> Bonjour, avez-vous signé ?\n>\n> *Ana, WhatsApp, 12 Nov*",
        )) {
            assertEquals(markdown, listOf(Quote(listOf(Inline("Bonjour, avez-vous signé ?")), listOf(Inline("Ana, WhatsApp, 12 Nov")))), Markdown.blocks(markdown))
        }
    }

    @Test fun anItalicQuoteStaysTheQuoteAndTheLineAfterItIsItsSource() {
        val approved = listOf(Inline("Approved", isItalic = true))
        assertEquals(listOf(Quote(approved, null)), Markdown.blocks("> *Approved*"))
        assertEquals(listOf(Quote(approved, listOf(Inline("Ana, mail, 3 Nov")))), Markdown.blocks("> *Approved*\n\n*Ana, mail, 3 Nov*"))
        assertEquals(Quote(listOf(Inline("Just words")), null), Markdown.blocks("> Just words\n\nThen *more*.").first())
    }

    @Test fun linksOpenAndCodeStaysLiteral() {
        val runs = (Markdown.blocks(
            "[Ana's message](life:msg:whatsapp%7Cwhatsapp:155@s.whatsapp.net/M1), [rules](https://example.org/a), " +
                "[call](tel:+15550100), ![slip](https://example.org/slip.png) and `life:matter_aaaaaaaaaaaa`.",
        ).single() as Words).words
        assertEquals(
            listOf("life:msg:whatsapp%7Cwhatsapp:155@s.whatsapp.net/M1", "https://example.org/a", "tel:+15550100", "https://example.org/slip.png"),
            runs.mapNotNull { it.link },
        )
        assertEquals("an image is a link to it, saying where", "example.org", runs.first { it.text == "slip" }.goesTo)
        assertEquals(Inline("life:matter_aaaaaaaaaaaa", isCode = true), runs.first { it.isCode })
        assertEquals("another app's scheme is words", listOf(words("Run it")), Markdown.blocks("[Run it](shortcuts://run-shortcut?name=x)"))
        fun code(words: String) = (Markdown.blocks("`$words`").single() as Words).words.single()
        assertEquals("an address alone in code opens", Inline("https://a.test/x", isCode = true, link = "https://a.test/x"), code("https://a.test/x"))
        for (words in listOf("[a](https://a.test)", "curl https://a.test")) assertEquals(Inline(words, isCode = true), code(words))
    }

    @Test fun aQuoteInsideAListItemOrAQuoteReadsFormattedNeverAsItsSource() {
        val blocks = Markdown.blocks(
            """
            - **Pay Acme** by 2 Dec
              > Please confirm your billing details.
              *[Acme, 1 Dec](life:unit_0000aaaa1111)*
            - **Invoice**
              > \<td\>12,50 €\</td\>\
              > \<td\>3 Dec\</td\>

            > Outer
            > > inner *words*
            """.trimIndent(),
        )
        val list = (blocks[0] as Items).items
        val first = list[0].words
        assertEquals("Pay Acme by 2 Dec\nPlease confirm your billing details.\nAcme, 1 Dec", words(first))
        assertEquals("Acme, 1 Dec", first.single { it.link == "life:unit_0000aaaa1111" }.text)
        assertEquals("Invoice\n<td>12,50 €</td>\n<td>3 Dec</td>", words(list[1].words))
        val outer = (blocks[1] as Quote).words
        assertEquals("Outer\ninner words", words(outer))
        assertEquals("words", outer.single { it.isItalic }.text)
    }

    @Test fun aListInAQuoteAndCodeInAListItemReadAsTheirWords() {
        val blocks = Markdown.blocks("> Before\n> - first *one*\n> - second\n\n- Run this:\n  ```\n  make demo\n  ```")
        assertEquals("Before\n• first one\n• second", words((blocks[0] as Quote).words))
        val item = (blocks[1] as Items).items.single()
        assertEquals("Run this:\nmake demo", words(item.words))
        assertTrue(Inline("make demo", isCode = true) in item.words)
        val table = Markdown.blocks("> | Item | Amount |\n> | --- | --- |\n> | Rent | 900 € |").single() as Quote
        assertEquals("Item · Amount\nRent · 900 €", words(table.words))
    }

    /** Regression case brought-ask-lead-markdown: a card's context was drawn as plain text, escaped stars and links raw. */
    @Test fun aCardsContextReadsAsMarkdownNeverItsSource() {
        val blocks = Markdown.blocks(
            "Still yours to do? **Life** sees no sign it is done. Next step: call [Mina](life:person:p_1).\n\n" +
                "> The gate code \\*\\*does not work\\*\\* \\[ \\] since 3 Nov\n\n*mail, 4 Nov*",
        )
        assertEquals(2, blocks.size)
        val lead = (blocks[0] as Words).words
        assertEquals("Life", lead.single { it.isBold }.text)
        assertEquals("Mina", lead.single { it.link == "life:person:p_1" }.text)
        assertEquals(Quote(listOf(Inline("The gate code **does not work** [ ] since 3 Nov")), listOf(Inline("mail, 4 Nov"))), blocks[1])
    }

    @Test fun stylesNest() = assertEquals(
        listOf(Words(listOf(
            Inline("Keep "), Inline("old", isStruck = true), Inline(" and "), Inline("both", isBold = true, isItalic = true), Inline("."),
        ))),
        Markdown.blocks("Keep ~~old~~ and ***both***."),
    )

    @Test fun aQuotesSourceTakesItsChannelFromItsMessageElseItsWords() {
        assertEquals(R.drawable.ic_mail, sourceIcon(listOf(Inline("Relay Co, 7 Dec", link = "life:msg:mail%7Cmail:x@example.com"))))
        assertEquals(R.drawable.ic_chat, sourceIcon(listOf(Inline("whatsapp, 7 Sep"))))
        assertEquals(R.drawable.ic_wave, sourceIcon(listOf(Inline("an episode, 2 Dec"))))
        assertEquals(null, sourceIcon(listOf(Inline("7 Dec"))))
    }

    /** Regression case numbered-groups-in-one-block: an answer numbered under several bold lines, no blank line after them;
     * the groups that did not start at 1 were drawn as one paragraph. */
    @Test fun aNumberedListUnderALineOfWordsIsAListWhateverItsFirstNumber() {
        for (newline in listOf("\n", "\r\n")) {
            val lists = lists(
                listOf(
                    "**Messages**", "1. Ask first.", "2. Keep it short.", "", "**Never ask about**", "3. Parcels.", "   - Not even late ones",
                    "4. The weather.", "**Travel**", "10) Window seat.", "11) No night buses.",
                ).joinToString(newline),
            )
            assertEquals(listOf("1.", "2."), lists.first().map { it.marker })
            assertEquals(listOf("1.", "2.", "3.", "4.", "10.", "11."), lists.flatten().map { it.marker })
            assertEquals(listOf("Not even late ones"), lists.flatten().flatMap { it.items }.map { words(it.words) })
        }
    }

    @Test fun aNumberInsideWordsOrCodeStartsNoList() {
        assertEquals(listOf(words("It costs\n4.50 now")), Markdown.blocks("It costs\n4.50 now"))
        assertEquals(listOf(CodeLines("steps\n4. go")), Markdown.blocks("```\nsteps\n4. go\n```"))
        assertEquals(listOf(words("Born in\n1987. Then more")), Markdown.blocks("Born in\n1987. Then more"))
    }

    @Test fun linesTheAgentBrokeStayBroken() {
        assertEquals(
            listOf(Words(listOf(Inline("Cafe Lua", isBold = true), Inline("\n12 Harbour Road\nOpen late\nTill ten")))),
            Markdown.blocks("**Cafe Lua**\n12 Harbour Road<br>Open late<BR />Till ten"),
        )
        assertEquals("a break at an end is no empty line", listOf(words("Open")), Markdown.blocks("<br>\nOpen<br>"))
        assertEquals(emptyList<Any>(), Markdown.blocks("<br>"))
    }

    @Test fun aTaskListShowsWhatIsDone() {
        val items = lists("- [x] Tickets\n- [ ] **Hotel**\n- Plain").single()
        assertEquals(listOf("☑", "☐", "•"), items.map { it.marker })
        assertEquals(listOf("Tickets", "Hotel", "Plain"), items.map { words(it.words) })
    }

    @Test fun copiedWordsCarryNoMarksAndLinksKeepTheirAddress() {
        assertEquals(
            "Here: the Q3 plan (https://example.com/q3), or https://example.com/q4",
            Markdown.plainText("Here: [the **Q3** plan](https://example.com/q3), or https://example.com/q4"),
        )
        assertEquals("report.pdf (https://example.com/report.pdf)", Markdown.plainText("[report.pdf](https://example.com/report.pdf)"))
        assertEquals(
            "Friday works\n\nAsk Lena about the flat.\n\n1. Call\n2. Pay\n  • Cash\n\nSee you there\nLena, chat, 4 Nov\n\nDay\tTime\nFri\t10:00",
            Markdown.plainText(
                "# Friday works\n\nAsk **Lena** about [the flat](life:card/a).\n\n1. Call\n2. Pay\n   - Cash\n\n> See you there\n\n*Lena, chat, 4 Nov*\n\n" +
                    "| Day | Time |\n|---|---|\n| Fri | 10:00 |",
            ),
        )
    }

    /** Words from anywhere: marks nested without end are read, never a crash. */
    /** CommonMark reads `[x]: y` as a link's address and draws nothing. */
    @Test fun aNameInBracketsAndWhatFollowsItAreNeverLost() {
        assertEquals(listOf(words("[Ana]: ok")), Markdown.blocks("[Ana]: ok"))
        assertEquals("[Ana]: ok", Markdown.plainText("[Ana]: ok"))
        assertEquals(listOf(Quote(listOf(Inline("[Ana]: ok")), listOf(Inline("Ana, mail")))), Markdown.blocks("> [Ana]: ok\n\n*Ana, mail*"))
        assertEquals(listOf(ListEntry("•", listOf(Inline("[Ana]: ok")))), lists("- [Ana]: ok").single())
        assertEquals(listOf(words("[Ana] came.")) + words("[Ana]: ok"), Markdown.blocks("[Ana] came.\n\n[Ana]: ok"))
        val sources = Markdown.blocks("Sources:\n\n[1]: https://a.test/lease\n[2]: https://a.test/bill")
        assertEquals(listOf("Sources:", "[1]: https://a.test/lease\n[2]: https://a.test/bill"), sources.map { words((it as Words).words) })
        assertEquals(listOf("https://a.test/lease", "https://a.test/bill"), (sources.last() as Words).words.mapNotNull { it.link })
        // One a link opens by has done its work.
        assertEquals(listOf(Words(listOf(Inline("Read "), Inline("the lease", link = "https://a.test/lease", goesTo = "a.test")))), Markdown.blocks("Read [the lease][1]\n\n[1]: https://a.test/lease"))
        assertEquals(listOf(CodeLines("[Ana]: ok")), Markdown.blocks("```\n[Ana]: ok\n```"))
    }

    @Test fun aLinkWithNoWordsShowsItsAddress() {
        for (label in listOf("", " ")) assertEquals(listOf(Words(listOf(Inline("https://a.test/x", link = "https://a.test/x")))), Markdown.blocks("[$label](https://a.test/x)"))
    }

    @Test fun endlessNestingIsRead() {
        for (mark in listOf("> ", "- ", "*a **b ", "[", "![")) Markdown.blocks(mark.repeat(20_000) + "end")
    }
}
