package com.ericedouard.life.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class WordsTest {
    private fun links(words: String) = wordPieces(words).filter { it.link != null }.map { it.text to it.link }

    @Test fun theWordsAreWholeWhateverTheirLinks() {
        val words = "See [the page](https://a.test/x) or https://b.test/y. Bye"
        assertEquals("See the page or https://b.test/y. Bye", wordPieces(words).joinToString("") { it.text })
        assertEquals(listOf("the page" to "https://a.test/x", "https://b.test/y" to "https://b.test/y"), links(words))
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
