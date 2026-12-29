package com.ericedouard.life.messaging

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `WrittenLinksTests`, on the same words. */
class WrittenLinksTest {
    private fun words(text: String, addresses: List<String> = emptyList()) =
        WrittenLinks.found(text, addresses).map { text.substring(it.range) }

    private fun AnnotatedString.linked(vararg addresses: String): List<String> {
        val marked = withWrittenLinks(addresses.toList(), Color.Blue) {}
        return marked.getLinkAnnotations(0, marked.length).map { marked.text.substring(it.start, it.end) }
    }

    @Test
    fun lifesAddressesAreMarkedOverTwoLinesAndTwiceAndAMissingOneDropsNoOther() {
        val text = "12 rue Jean-Jaurès\n69002 Lyon, or 3 rue Bleue? 3 rue Bleue!"
        assertEquals(
            listOf("12 rue Jean-Jaurès\n69002 Lyon", "3 rue Bleue", "3 rue Bleue"),
            words(text, listOf("not in it 5", "12 rue Jean-Jaurès\n69002 Lyon", "3 rue Bleue")),
        )
    }

    @Test
    fun anAddressOpensInAMapsAppOnOneLine() {
        assertEquals("geo:0,0?q=12%20rue%20Bleue%2C%2069002%20Lyon", WrittenLinks.mapsUrl("12 rue Bleue\n69002 Lyon"))
    }

    @Test
    fun aPhoneNumberIsDialledByItsDigits() {
        assertEquals(listOf("+33 6 12 34 56 78"), words("call +33 6 12 34 56 78 now"))
        assertEquals(listOf("(415) 555-0100"), words("call (415) 555-0100"))
        assertEquals("tel:+66812345678", WrittenLinks.phoneUrl("+66 81 234 5678"))
        assertEquals("tel:0812345678", WrittenLinks.phoneUrl("081-234-5678"))
        assertEquals("tel:4155550100", WrittenLinks.phoneUrl("(415) 555-0100"))
    }

    @Test
    fun anOrderNumberAnAccountNumberOrADateIsNoPhoneNumber() {
        for (number in listOf("12345678901", "123-4-56789-0", "08-12-2026", "99999999999999")) {
            assertNull(number, WrittenLinks.phoneUrl(number))
            assertEquals(emptyList<String>(), words("it is $number"))
        }
        assertEquals(emptyList<String>(), words("See you at 8"))
    }

    @Test
    fun anAddressPartlyBoldIsOneLinkAndWhatIsALinkOrCodeStaysAsItIs() {
        val bold = buildAnnotatedString {
            append("Meet at ")
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("12 rue") }
            append(" Bleue")
        }
        assertEquals(listOf("12 rue Bleue"), bold.linked("12 rue Bleue"))
        val code = buildAnnotatedString { withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append("12 rue Bleue") } }
        assertTrue(code.linked("12 rue Bleue").isEmpty())
        val link = buildAnnotatedString { withLink(LinkAnnotation.Url("https://example.org")) { append("12 rue Bleue") } }
        assertEquals(1, link.linked("12 rue Bleue").size)
    }
}
