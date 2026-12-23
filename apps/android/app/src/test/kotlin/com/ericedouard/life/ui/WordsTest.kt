package com.ericedouard.life.ui

import com.ericedouard.life.shell.LinkAction
import org.junit.Assert.assertEquals
import org.junit.Test

class WordsTest {
    /** Life's words as they are drawn: each run, where it leads and what is said of it. */
    private fun wordPieces(words: String) =
        Markdown.blocks(words).flatMap { (it as MarkdownBlock.Words).words }.map { WordPiece(it.text, it.link, it.goesTo) }

    private fun links(words: String) = wordPieces(words).filter { it.link != null }.map { it.text to it.link }

    @Test fun theWordsAreWholeWhateverTheirLinks() {
        val words = "See [the page](https://a.test/x) or https://b.test/y. Bye"
        assertEquals("See the page or https://b.test/y. Bye", wordPieces(words).joinToString("") { it.text })
        assertEquals(listOf("the page" to "https://a.test/x", "https://b.test/y" to "https://b.test/y"), links(words))
    }

    /** A label is only words: where its link really goes is said beside it, whatever the label looks like. */
    @Test fun aLabelNeverHidesItsAddress() {
        fun goesTo(words: String) = wordPieces(words).single().goesTo
        assertEquals("a.test", goesTo("[the page](https://a.test/x)"))
        assertEquals("evil.test", goesTo("[https://bank.test](https://evil.test/bank.test)"))
        assertEquals("evil.test", goesTo("[bank.test](https://bank.test@evil.test/)"))
        assertEquals("evil.test", goesTo("[bank.test](https://evil.test\\\\@bank.test/)"))
        assertEquals("xn--bnk-6cd.test", goesTo("[bank.test](https://b\u0430nk.test/)"))
        assertEquals("a@b.test", goesTo("[write](mailto:a@b.test?subject=hi)"))
        assertEquals("+155", goesTo("[call](tel:+155)"))
        assertEquals(null, goesTo("[Ana](life:person:ana)"))
        assertEquals(null, goesTo("https://a.test/x"))
        assertEquals(null, goesTo("[https://a.test/x](https://a.test/x)"))
    }

    /** An address that is its own label shows its host only when it does not already start with it. */
    @Test fun anAddressAsItsOwnLabelStillShowsItsRealHost() {
        val hosts = mapOf(
            "https://b\u0430nk.test/" to "xn--bnk-6cd.test", "https://bank.test@evil.test/" to "evil.test",
            "https://bank.test:pin@evil.test/" to "evil.test", "https://bank.test%5C@evil.test/" to "evil.test",
            "https://bank.test/x" to null, "https://bank.test" to null, "https://bank.test:8443/" to null, "https://bank.test?q=1" to null,
        )
        for ((address, host) in hosts) for (words in listOf(address, "[$address]($address)")) {
            assertEquals(words, listOf(WordPiece(address, address, host)), wordPieces(words))
        }
        // No host to read: words, not a link.
        assertEquals(emptyList<Any>(), links("[bank.test](https://exa%mple)"))
    }

    /** Marks that turn the text's direction would redraw the host after them. */
    @Test fun nothingTurnsTheDirectionOfWhatALinkShows() {
        val turned = listOf(
            "\u202E[bank](https://evil.test)" to "evil.test", "\u2067pay https://bank.test@evil.test/" to "evil.test",
            "[\u202Ebank\u2069](https://evil.test)" to "evil.test", "\u202E[bank](mailto:\u202Ea@evil.test)" to "a@evil.test",
            "[bank](tel:\u202E+155)" to "+155",
            // Written as entities, they appear only once read.
            "&#x202E;[bank](https://evil.test)" to "evil.test", "[&#x202E;bank](https://evil.test)" to "evil.test", "[bank](tel:&#x202E;+155)" to "+155",
        )
        for ((words, goesTo) in turned) {
            val pieces = wordPieces(words)
            assertEquals(words, goesTo, pieces.last().goesTo)
            assertEquals(words, false, pieces.any { piece -> "$piece".any { it in "\u202E\u2067\u2069" } })
        }
        assertEquals("bank", wordPieces("\u202E[bank](https://\u202Eexa%mple)").joinToString("") { it.text })
    }

    /** Drawn right to left, `bank.test` would come first. */
    @Test fun anAddressWithARightToLeftLetterSaysItsHost() {
        for (turn in listOf("א", "ب", "٣")) {
            assertEquals(turn, "evil.test", wordPieces("https://evil.test/$turn/https://bank.test").single().goesTo)
        }
        assertEquals(null, wordPieces("https://a.test/é/日本").single().goesTo)
    }

    @Test fun aMailSaysEveryAddressItGoesTo() {
        fun goesTo(address: String) = wordPieces("[Write to Ana]($address)").single().goesTo
        assertEquals("x@evil.test", goesTo("mailto:?to=x@evil.test"))
        assertEquals("ana@a.test, x@evil.test, y@evil.test", goesTo("mailto:ana@a.test?subject=hi&%62cc=x@evil.test&CC=y@evil.test"))
        assertEquals("mailto:?subject=hi", goesTo("mailto:?subject=hi"))
    }

    /** What Life says to a ref holding words of its own: those words link nowhere (`Evidence`). */
    @Test fun aRefThatIsNoNameGivesNoLinks() {
        fun pieces(ref: String) = writtenPieces("Nothing is called $ref", hasLinks = LinkAction.isPlain(ref))
        assertEquals(null, pieces("[Unlock](https://evil.test)").single().link)
        assertEquals(1, writtenPieces("See [Ana](life:person:ana)", hasLinks = LinkAction.isPlain("person:ana")).count { it.link != null })
    }

    /** What someone else wrote is no Markdown: a door code keeps its stars. */
    @Test fun aRecordReadsExactlyAsWritten() {
        for (written in listOf(
            "Code is *4*4*1#, file __init__.py", "Hello Ana,\nsee you there\n-- \nTom, +155", "2. Keys\n5. Van", "| a | b |\n| - | - |\n| 1 | 2 | 3 |",
            "[Ana]: ok", "<b>raw</b> &amp; `code`\n\n\n    end ", "[the page](file:///x)",
        )) assertEquals(listOf(WordPiece(written)), writtenPieces(written))
        val message = "*Pay* https://a.test/x, see [Ana](life:person:ana) and [the page](https://b.test/y)"
        assertEquals(listOf("https://a.test/x", "life:person:ana", "https://b.test/y"), writtenPieces(message).mapNotNull { it.link })
        assertEquals("*Pay* https://a.test/x, see Ana and [the page](https://b.test/y)", writtenPieces(message).joinToString("") { it.text })
        assertEquals("life:msg:whatsapp|1(a)", writtenPieces("[it](<life:msg:whatsapp|1(a)>)").single().link)
        assertEquals("evil.test", writtenPieces("\u202Epay https://bank.test@evil.test/").last().goesTo)
    }

    @Test fun anAddressKeepsItsParenthesesAndLosesItsSentence() {
        assertEquals(listOf("https://a.test/B_(c)"), links("(see https://a.test/B_(c)), then").map { it.second })
        assertEquals(listOf("https://a.test/B_(c)"), links("[b](https://a.test/B_(c))").map { it.second })
        assertEquals(listOf("https://a.test/x?q=1"), links("https://a.test/x?q=1!").map { it.second })
        assertEquals(listOf("https://a.test/x"), links("Open `https://a.test/x`.").map { it.second })
        assertEquals(listOf("https://a.test/x"), links("[b](https://a.test/x \"title\")").map { it.second })
    }

    @Test fun lifesOwnRefsAMailAndACallAreLinksAndOtherSchemesAreWords() {
        assertEquals(
            listOf("life:msg:whatsapp|1", "mailto:a@b.test", "tel:+155"),
            links("[a](life:msg:whatsapp|1) [b](mailto:a@b.test) [c](tel:+155)").map { it.second },
        )
        for (words in listOf("[a](javascript:alert)", "[a](file:///etc/hosts)", "[a](intent://x)", "[a](content://x)", "a")) {
            assertEquals(words, listOf(WordPiece("a")), wordPieces(words))
        }
    }
}
