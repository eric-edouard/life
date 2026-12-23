package com.ericedouard.life.ui

import android.content.ClipData
import android.content.ClipDescription
import android.os.PersistableBundle
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.offset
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
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.shell.LinkAction
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Opens a link of Life's words: a page of the app for `life:`, else the phone's own app for it. */
val LocalOpenLink = staticCompositionLocalOf<(String) -> Unit> { {} }

/** Life's words, drawn from their Markdown, with Copy under them (issue #4654) and `more` beside it. */
@Composable
fun SelectableWords(words: String, isAnswer: Boolean = false, copy: String = "Copy", more: @Composable RowScope.() -> Unit = {}) {
    Column {
        MarkdownWords(words, isAnswer)
        // The icons, not their tap targets, line up with the words above.
        Row(Modifier.offset(x = (-12).dp)) {
            CopyButton(remember(words) { Markdown.plainText(words) }, copy)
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

private val bareAddress = Regex("""https?://[^\s<>]+""")

/** What a tap may open: a web page, a mail, a call, or one of Life's own refs. */
private val openable = Regex("(https?://|mailto:|tel:|life:).+", RegexOption.IGNORE_CASE)

/** Characters that turn the direction of what follows: anywhere before a link, they could redraw the host beside it. */
private val turning = Regex("[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]")

internal fun String.withoutTurning() = replace(turning, "")

/** `label` as a link to `address`. Null for an address of another kind, or a web one whose host can't be read: only words. */
fun linkTo(label: String, address: String): WordPiece? {
    if (!openable.matches(address)) return null
    val host = if (address.startsWith("http", ignoreCase = true)) address.toHttpUrlOrNull()?.host ?: return null else null
    val goesTo = when {
        host != null -> host.takeIf { label != address || !startsWithHost(address, it) || mayTurn(address) }
        label == address -> null
        else -> reached(address)
    }
    return WordPiece(label, address, goesTo)
}

/** `words` cut at the web addresses written bare in them. */
fun bareLinks(words: String): List<WordPiece> = buildList {
    var from = 0
    for (match in bareAddress.findAll(words)) {
        val address = withoutTail(match.value)
        val link = linkTo(address, address) ?: continue
        if (match.range.first > from) add(WordPiece(words.substring(from, match.range.first)))
        add(link)
        from = match.range.first + address.length
    }
    if (from < words.length) add(WordPiece(words.substring(from)))
}

/** Life's own `[label](life:…)`, the ref in <> or with balanced parentheses. */
private val lifeLink = Regex("""\[([^\[\]]+)]\(\s*(?:<(life:[^<>]+)>|(life:(?:[^\s()]|\([^\s()]*\))+))\s*\)""", RegexOption.IGNORE_CASE)

/** A record's words cut at the web addresses and Life's own links in them, every other character as written; whole, with `hasLinks` false. */
fun writtenPieces(written: String, hasLinks: Boolean = true): List<WordPiece> = if (!hasLinks) listOf(WordPiece(written)) else buildList {
    val words = written.withoutTurning()
    var from = 0
    for (match in lifeLink.findAll(words)) {
        val link = linkTo(match.groupValues[1], match.groupValues[2] + match.groupValues[3]) ?: continue
        addAll(bareLinks(words.substring(from, match.range.first)))
        add(link)
        from = match.range.last + 1
    }
    addAll(bareLinks(words.substring(from)))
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
