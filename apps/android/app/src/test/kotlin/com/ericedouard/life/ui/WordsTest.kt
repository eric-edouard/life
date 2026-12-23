package com.ericedouard.life.ui

import com.ericedouard.life.shell.LinkAction
import org.junit.Assert.assertEquals
import org.junit.Test

class WordsTest {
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
        assertEquals("evil.test", goesTo("[bank.test](https://evil.test\\@bank.test/)"))
        assertEquals("xn--bnk-6cd.test", goesTo("[bank.test](https://b\u0430nk.test/)"))
        assertEquals("a@b.test", goesTo("[write](mailto:a@b.test?subject=hi)"))
        assertEquals("+155", goesTo("[call](tel:+155)"))
        assertEquals(null, goesTo("[Ana](life:person:ana)"))
        assertEquals(null, goesTo("https://a.test/x"))
        assertEquals(null, goesTo("[https://a.test/x](https://a.test/x)"))
        assertEquals("bank.test", wordPieces("[\u202Ebank.test\u2069](https://evil.test)").single().text)
    }

    /** What Life says to a ref holding words of its own: those words link nowhere (`Evidence`). */
    @Test fun aRefThatIsNoNameGivesNoLinks() {
        fun pieces(ref: String) = wordPieces("Nothing is called $ref", hasLinks = LinkAction.isPlain(ref))
        assertEquals(null, pieces("[Unlock](https://evil.test)").single().link)
        assertEquals(1, wordPieces("See [Ana](life:person:ana)", hasLinks = LinkAction.isPlain("person:ana")).count { it.link != null })
    }

    @Test fun anAddressKeepsItsParenthesesAndLosesItsSentence() {
        assertEquals(listOf("https://a.test/B_(c)"), links("(see https://a.test/B_(c)), then").map { it.second })
        assertEquals(listOf("https://a.test/B_(c)"), links("[b](https://a.test/B_(c))").map { it.second })
        assertEquals(listOf("https://a.test/x?q=1"), links("https://a.test/x?q=1!").map { it.second })
        assertEquals(listOf("https://a.test/x"), links("[b](https://a.test/x \"title\")").map { it.second })
    }

    @Test fun lifesOwnRefsAMailAndACallAreLinksAndOtherSchemesAreWords() {
        assertEquals(
            listOf("life:msg:whatsapp|1", "mailto:a@b.test", "tel:+155"),
            links("[a](life:msg:whatsapp|1) [b](mailto:a@b.test) [c](tel:+155)").map { it.second },
        )
        for (words in listOf("[a](javascript:alert)", "[a](file:///etc/hosts)", "[a](intent://x)", "[a](content://x)", "plain", "")) {
            assertEquals(words, emptyList<Any>(), links(words))
            assertEquals(words, wordPieces(words).joinToString("") { it.text })
        }
    }
}
