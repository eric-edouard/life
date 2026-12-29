package com.ericedouard.life.messaging

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextDecoration
import java.net.URLEncoder

/** The street addresses and phone numbers in a chat's words, as links (the iPhone's `WrittenLinks`): Life sends the
 * addresses with the message, a phone number is told here. */
internal object WrittenLinks {
    data class Found(val range: IntRange, val url: String)

    private val MAYBE_PHONE = Regex("""(?<![\p{L}\p{N}/.,:+@-])(?:\+|\(?\d)[\d() .\u00A0-]{6,20}\d(?![\p{L}\p{N}/:])""")
    private val DATE = Regex("""\d{1,2}[-./ ]\d{1,2}[-./ ]\d{2,4}""")
    private val AMERICAN = Regex("""\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}""")

    /** Every one in `text`, in order and never overlapping. */
    fun found(text: String, addresses: List<String>): List<Found> {
        val all = mutableListOf<Found>()
        for (address in addresses) {
            if (address.isEmpty()) continue
            var at = text.indexOf(address)
            while (at >= 0) {
                all += Found(at until at + address.length, mapsUrl(address))
                at = text.indexOf(address, at + address.length)
            }
        }
        if (text.count { it in '0'..'9' } >= LEAST_DIGITS) {
            for (match in MAYBE_PHONE.findAll(text)) phoneUrl(match.value)?.let { all += Found(match.range, it) }
        }
        val kept = mutableListOf<Found>()
        for (next in all.sortedWith(compareBy({ it.range.first }, { -it.range.last }))) {
            if (kept.isEmpty() || kept.last().range.last < next.range.first) kept += next
        }
        return kept
    }

    /** Android asks which maps app, or opens the one he always uses. */
    fun mapsUrl(address: String): String {
        val line = address.lines().joinToString(", ") { it.trim() }
        return "geo:0,0?q=" + URLEncoder.encode(line, "UTF-8").replace("+", "%20")
    }

    /** A number someone would call, never an order number, an account number or a date: it begins with + or 0, or is
     * written as an American one. */
    fun phoneUrl(words: String): String? {
        val digits = words.filter { it in '0'..'9' }
        if (digits.length !in LEAST_DIGITS..MOST_DIGITS || DATE.matches(words)) return null
        if (!words.startsWith("+") && !digits.startsWith("0") && !AMERICAN.matches(words)) return null
        return "tel:" + (if (words.startsWith("+")) "+" else "") + digits
    }

    private const val LEAST_DIGITS = 8
    private const val MOST_DIGITS = 15
}

/** These words with their addresses and phone numbers as links, but inside a link or code. Looked for in the whole block:
 * an address may run over two lines or be partly bold. Null: not a message, so nothing is looked for. */
internal fun AnnotatedString.withWrittenLinks(addresses: List<String>?, linkColour: Color, openLink: (String) -> Unit): AnnotatedString {
    if (addresses == null) return this
    val found = WrittenLinks.found(text, addresses).filter { (range) ->
        getLinkAnnotations(range.first, range.last + 1).isEmpty() &&
            spanStyles.none { it.item.fontFamily == FontFamily.Monospace && it.start <= range.last && it.end > range.first }
    }
    if (found.isEmpty()) return this
    val words = this
    return buildAnnotatedString {
        append(words)
        val look = TextLinkStyles(SpanStyle(color = linkColour, textDecoration = TextDecoration.Underline))
        for ((range, url) in found) addLink(LinkAnnotation.Clickable(url, look) { openLink(url) }, range.first, range.last + 1)
    }
}
