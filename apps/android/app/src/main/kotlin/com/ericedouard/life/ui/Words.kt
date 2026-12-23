package com.ericedouard.life.ui

import android.content.ClipData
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
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import kotlinx.coroutines.launch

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
            for (piece in if (hasLinks) wordPieces(words) else listOf(WordPiece(words))) {
                val address = piece.link
                if (address == null) {
                    append(piece.text)
                } else {
                    val look = TextLinkStyles(SpanStyle(color = brand.ai, textDecoration = TextDecoration.Underline))
                    withLink(LinkAnnotation.Clickable(address, look) { open(address) }) { append(piece.text) }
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

/** Puts words on the clipboard as they are written. The system itself shows what was copied. */
@Composable
fun copier(): (String) -> Unit {
    val clipboard = LocalClipboard.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    return { words ->
        scope.launch {
            clipboard.setClipEntry(ClipData.newPlainText("Life", words).toClipEntry())
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        }
    }
}

@Composable
private fun CopyButton(words: String, label: String) {
    val copy = copier()
    IconButton({ copy(words) }) { Icon(painterResource(R.drawable.ic_copy), contentDescription = label, tint = Brand.current.muted) }
}

/** A run of words, and where it leads when it is a link. */
data class WordPiece(val text: String, val link: String? = null)

private val linkPattern = Regex(
    // [label](address), the address in <> or with balanced parentheses, a title after it left out; or a bare address.
    """\[([^\[\]]+)]\(\s*(?:<([^<>]+)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+"[^"]*")?\s*\)|(https?://[^\s<>]+)""",
)

/** What a tap may open: a web page, a mail, a call, or one of Life's own refs. */
private val openable = Regex("(https?://|mailto:|tel:|life:).+", RegexOption.IGNORE_CASE)

/** `words` cut at its links. An address of another kind is no link: its words stay as Life wrote them. */
fun wordPieces(words: String): List<WordPiece> = buildList {
    var from = 0
    fun plain(until: Int) {
        if (until > from) add(WordPiece(words.substring(from, until)))
    }
    for (match in linkPattern.findAll(words)) {
        val bare = match.groupValues[4]
        val address = bare.ifEmpty { match.groupValues[2] + match.groupValues[3] }.let { if (bare.isEmpty()) it else withoutTail(it) }
        if (!openable.matches(address)) continue
        plain(match.range.first)
        add(WordPiece(match.groupValues[1].ifEmpty { address }, address))
        from = if (bare.isEmpty()) match.range.last + 1 else match.range.first + address.length
    }
    plain(words.length)
}

/** A bare address without the punctuation of its sentence: a closing parenthesis stays when the address opened it. */
private fun withoutTail(address: String): String {
    var end = address
    while (end.last() in ".,;:!?'\"*_”’" || (end.last() == ')' && end.count { it == ')' } > end.count { it == '(' })) end = end.dropLast(1)
    return end
}
