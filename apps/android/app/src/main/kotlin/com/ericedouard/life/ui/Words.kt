package com.ericedouard.life.ui

import android.content.ClipData
import android.content.ClipDescription
import android.os.PersistableBundle
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.toClipEntry
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.shell.LinkAction
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Opens a link of Life's words: a page of the app for `life:`, else the phone's own app for it. */
val LocalOpenLink = staticCompositionLocalOf<(String) -> Unit> { {} }

/** Life's words: their links open unless `hasLinks` is false, and they can be selected and copied, links' addresses included
 * (issue #4654). `more` stands beside Copy. */
@Composable
fun SelectableWords(
    words: String, style: TextStyle = body(Brand.current.ink), hasLinks: Boolean = true, copy: String = "Copy",
    more: @Composable RowScope.() -> Unit = {},
) {
    val brand = Brand.current
    val open = LocalOpenLink.current
    val linked = remember(words, hasLinks, brand.ai, open) {
        buildAnnotatedString {
            for (piece in wordPieces(words, hasLinks)) {
                val address = piece.link
                if (address == null) {
                    append(piece.text)
                } else {
                    val look = TextLinkStyles(SpanStyle(color = brand.ai, textDecoration = TextDecoration.Underline))
                    withLink(LinkAnnotation.Clickable(address, look) { open(address) }) {
                        append(piece.text)
                        // Where it really goes, read before he taps: the label is only words.
                        if (piece.goesTo != null) {
                            withStyle(SpanStyle(color = brand.muted, textDecoration = TextDecoration.None)) { append(" (${piece.goesTo})") }
                        }
                    }
                }
            }
        }
    }
    Column {
        SelectionContainer { BasicText(linked, style = style) }
        // The icons, not their tap targets, line up with the words above.
        Row(Modifier.offset(x = (-12).dp)) {
            CopyButton(words, copy)
            more()
        }
    }
}

/** Puts words on the clipboard as they are written. The system itself shows what was copied, but for a secret. */
@Composable
fun copier(isSecret: Boolean = false): (String) -> Unit {
    val clipboard = LocalClipboard.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    return { words ->
        scope.launch {
            val clip = ClipData.newPlainText("Life", words)
            if (isSecret) clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
            clipboard.setClipEntry(clip.toClipEntry())
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        }
    }
}

@Composable
fun CopyButton(words: String, label: String = "Copy", isSecret: Boolean = false) {
    val copy = copier(isSecret)
    IconButton({ copy(words) }) { Icon(painterResource(R.drawable.ic_copy), contentDescription = label, tint = Brand.current.muted) }
}

/** A run of words, where it leads when it is a link, and that said beside it when the words are not the address itself. */
data class WordPiece(val text: String, val link: String? = null, val goesTo: String? = null)

private val linkPattern = Regex(
    // [label](address), the address in <> or with balanced parentheses, a title after it left out; or a bare address.
    """\[([^\[\]]+)]\(\s*(?:<([^<>]+)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+"[^"]*")?\s*\)|(https?://[^\s<>]+)""",
)

/** What a tap may open: a web page, a mail, a call, or one of Life's own refs. */
private val openable = Regex("(https?://|mailto:|tel:|life:).+", RegexOption.IGNORE_CASE)

/** Characters that turn the direction of what follows: anywhere before a link, they could redraw the host beside it. */
private val turning = Regex("[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]")

/** `written` cut at its links; whole, with `hasLinks` false. An address of another kind, or a web one whose host can't be
 * read, is no link: its words stay as Life wrote them. */
fun wordPieces(written: String, hasLinks: Boolean = true): List<WordPiece> = if (!hasLinks) listOf(WordPiece(written)) else buildList {
    val words = written.replace(turning, "")
    var from = 0
    fun plain(until: Int) {
        if (until > from) add(WordPiece(words.substring(from, until)))
    }
    for (match in linkPattern.findAll(words)) {
        val bare = match.groupValues[4]
        val address = bare.ifEmpty { match.groupValues[2] + match.groupValues[3] }.let { if (bare.isEmpty()) it else withoutTail(it) }
        if (!openable.matches(address)) continue
        val isWeb = address.startsWith("http", ignoreCase = true)
        val host = if (isWeb) address.toHttpUrlOrNull()?.host ?: continue else null
        plain(match.range.first)
        val label = match.groupValues[1].ifEmpty { address }
        val goesTo = when {
            host != null -> host.takeIf { label != address || !startsWithHost(address, it) || mayTurn(address) }
            label == address -> null
            else -> reached(address)
        }
        add(WordPiece(label, address, goesTo))
        from = if (bare.isEmpty()) match.range.last + 1 else match.range.first + address.length
    }
    plain(words.length)
}

/** Whether a web address shows `host`, the one the browser reads, where he looks for it: not a name before an `@`, nor a
 * look-alike letter, which `host` spells out. */
private fun startsWithHost(address: String, host: String): Boolean {
    val shown = address.substringAfter("://")
    return shown.startsWith(host) && (shown.length == host.length || shown[host.length] in "/:?#")
}

/** Whether a right-to-left letter or digit in `address` may have what follows it drawn before the host. */
private fun mayTurn(address: String) = address.codePoints().anyMatch {
    Character.getDirectionality(it) in listOf(
        Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC, Character.DIRECTIONALITY_ARABIC_NUMBER,
    )
}

/** Whom a mail or a call reaches: every address a mail goes to, wherever it is written, a call's number. Life's own refs
 * stay in the app: nothing to say. */
private fun reached(address: String): String? {
    val (scheme, rest) = address.split(":", limit = 2)
    if (scheme.equals("life", ignoreCase = true)) return null
    val (first, query) = (rest.split("?", limit = 2) + "").take(2)
    val others = query.split("&").map { (it.split("=", limit = 2) + "").take(2) }
        .filter { (name, _) -> LinkAction.decoded(name).lowercase() in listOf("to", "cc", "bcc") }.map { (_, value) -> value }
    return (listOf(first) + others).filter(String::isNotBlank).joinToString(", ").ifEmpty { address }
}

/** A bare address without the punctuation of its sentence: a closing parenthesis stays when the address opened it. */
internal fun withoutTail(address: String): String {
    var end = address.length
    var unopened = address.count { it == ')' } - address.count { it == '(' }
    while (end > 0) {
        val last = address[end - 1]
        if (last == ')' && unopened > 0) unopened-- else if (last !in ".,;:!?'\"*_`”’") break
        end--
    }
    return address.take(end)
}
