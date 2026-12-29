package com.ericedouard.life.messaging

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import java.net.URI

/**
 * Pure, spec-exact messaging formatter mirroring `apps/server/src/sources/shared/format-message.ts` and iOS
 * `ChatFormatting.swift`, verified against `fixtures/messaging-formatting-cases.json`.
 */
object ChatFormatting {
    enum class Syntax { MARKDOWN, WHATSAPP }

    sealed interface InlineNode {
        data class Text(val text: String) : InlineNode
        data class Bold(val children: List<InlineNode>, val delim: String = "**") : InlineNode
        data class Italic(val children: List<InlineNode>, val delim: String = "_") : InlineNode
        data class Strikethrough(val children: List<InlineNode>, val delim: String = "~~") : InlineNode
        data class Underline(val children: List<InlineNode>) : InlineNode
        data class Spoiler(val children: List<InlineNode>) : InlineNode
        data class InlineCode(val text: String, val raw: String = "`$text`") : InlineNode
        data class Link(
            val children: List<InlineNode>,
            val href: String,
            val safe: Boolean,
            val misleading: Boolean,
        ) : InlineNode
        data class Image(val alt: String, val href: String, val safe: Boolean) : InlineNode
    }

    data class ListItem(val marker: Int, val children: List<InlineNode>)

    sealed interface BlockNode {
        data class Paragraph(val lines: List<List<InlineNode>>) : BlockNode
        data class Heading(val level: Int, val children: List<InlineNode>) : BlockNode
        data class CodeBlock(val language: String, val code: String, val raw: String = code) : BlockNode
        data class Blockquote(val lines: List<List<InlineNode>>) : BlockNode
        data class ListBlock(val ordered: Boolean, val start: Int, val items: List<ListItem>) : BlockNode
        data class Table(val headers: List<List<InlineNode>>, val rows: List<List<List<InlineNode>>>) : BlockNode
    }

    private val WHATSAPP_SYNTAX_CHANNELS = setOf("whatsapp", "messenger", "instagram")
    private val ESCAPABLE = setOf('*', '_', '~', '`', '[', ']', '(', ')', '|', '\\', '<', '>', '#', '-')
    private val SAFE_SCHEMES = setOf("http", "https", "mailto")
    private val MATRIX_TO_HOSTS = setOf("matrix.to", "www.matrix.to")
    private val FENCE_OPEN = Regex("^(`{3,})([A-Za-z0-9_+-]*)\\s*$")
    private val HEADING = Regex("^(#{1,6})\\s+(.+)$")
    private val TRAILING_HASHES = Regex("\\s+#+\\s*$")
    private val UNORDERED = Regex("^[-*]\\s+(.+)$")
    private val ORDERED = Regex("^(\\d{1,2})\\.\\s+(.+)$")
    private val QUOTE = Regex("^>(?:\\s?(.*))?$")
    private val TABLE_SEP = Regex("^\\s*\\|?\\s*:?-{3,}:?\\s*(?:\\|\\s*:?-{3,}:?\\s*)*\\|?\\s*$")
    private val DOMAIN_LIKE = Regex(
        "(?:https?://|www\\.)[^\\s)]+|\\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\\.[a-z]{2,24}\\b",
        RegexOption.IGNORE_CASE,
    )

    private const val PARSE_CACHE_LIMIT = 512
    private val blockCache = object : LinkedHashMap<String, List<BlockNode>>(128, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, List<BlockNode>>?): Boolean =
            size > PARSE_CACHE_LIMIT
    }
    private val annotatedCache = object : LinkedHashMap<String, AnnotatedString>(128, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, AnnotatedString>?): Boolean =
            size > PARSE_CACHE_LIMIT
    }

    /** Zero-allocation O(n) scan: returns false when `text` has no formatting markers (including ordinary sentences ending in `.`). */
    fun mayContainFormatting(text: String): Boolean {
        var lineStart = true
        var digits = 0
        for (i in text.indices) {
            when (val ch = text[i]) {
                '*', '_', '~', '`', '[', '<', '>', '#', '-', '|', '\\' -> return true
                '\n' -> {
                    lineStart = true
                    digits = 0
                }
                in '0'..'9' -> {
                    digits = if (lineStart && digits < 3) digits + 1 else 3
                }
                '.' -> {
                    if (lineStart && digits in 1..2 && i + 1 < text.length && (text[i + 1] == ' ' || text[i + 1] == '\t')) {
                        return true
                    }
                    lineStart = false
                    digits = 0
                }
                else -> {
                    lineStart = false
                    digits = 0
                }
            }
        }
        return false
    }

    /** Bounded LRU-cached `parseBlocks` so LazyColumn scroll flings at 120fps never re-parse off-screen messages. */
    fun parseBlocksCached(text: String, syntax: Syntax): List<BlockNode> {
        val key = "${syntax.ordinal}|$text"
        synchronized(blockCache) {
            blockCache[key]?.let { return it }
        }
        val parsed = parseBlocks(text, syntax)
        synchronized(blockCache) {
            blockCache[key] = parsed
        }
        return parsed
    }

    internal fun cachedAnnotated(key: String): AnnotatedString? = synchronized(annotatedCache) { annotatedCache[key] }

    internal fun putCachedAnnotated(key: String, value: AnnotatedString) {
        synchronized(annotatedCache) {
            annotatedCache[key] = value
        }
    }

    fun syntaxForChannel(channel: String?): Syntax =
        if (channel != null && channel in WHATSAPP_SYNTAX_CHANNELS) Syntax.WHATSAPP else Syntax.MARKDOWN

    fun isSafeOutboundUrl(href: String): Boolean {
        val trimmed = href.trim()
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return false
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme !in SAFE_SCHEMES) return false
        if (scheme == "mailto") return !uri.schemeSpecificPart.isNullOrEmpty()
        val host = uri.host?.lowercase() ?: return false
        return host.isNotEmpty() && host !in MATRIX_TO_HOSTS
    }

    fun isMisleadingLinkLabel(label: String, href: String): Boolean {
        val uri = runCatching { URI(href.trim()) }.getOrNull() ?: return false
        if (uri.scheme?.equals("mailto", ignoreCase = true) == true) return false
        val targetHost = normalizeHost(uri.host ?: return false)
        for (match in DOMAIN_LIKE.findAll(label)) {
            val raw = match.value
            val lower = raw.lowercase()
            val candidate = if (lower.startsWith("http://") || lower.startsWith("https://")) raw else "https://$raw"
            val labelHost = runCatching { URI(candidate).host }.getOrNull() ?: continue
            if (normalizeHost(labelHost) != targetHost) return true
        }
        return false
    }

    private fun normalizeHost(host: String): String = host.lowercase().removePrefix("www.")

    fun approvalDestinationSuffix(label: String, href: String): String? {
        val clean = href.trim()
        val trimmedLabel = label.trim()
        if (
            trimmedLabel == clean ||
            trimmedLabel == clean.removePrefix("mailto:") ||
            trimmedLabel == clean.removePrefix("https://") ||
            trimmedLabel == clean.removePrefix("http://")
        ) {
            return null
        }
        return " ($clean)"
    }

    fun linkAsPlain(label: String, href: String, safe: Boolean): String {
        if (!safe) return label
        return approvalDestinationSuffix(label, href)?.let { "$label$it" } ?: label
    }

    fun imageAsPlain(alt: String, href: String, safe: Boolean): String =
        when {
            alt.isNotEmpty() && safe -> "$alt ($href)"
            alt.isNotEmpty() -> alt
            safe -> href
            else -> ""
        }

    fun plainOfInlines(nodes: List<InlineNode>): String = buildString {
        for (node in nodes) {
            when (node) {
                is InlineNode.Text -> append(node.text)
                is InlineNode.InlineCode -> append(node.text)
                is InlineNode.Image -> append(imageAsPlain(node.alt, node.href, node.safe))
                is InlineNode.Link -> append(linkAsPlain(plainOfInlines(node.children), node.href, node.safe))
                is InlineNode.Bold -> append(plainOfInlines(node.children))
                is InlineNode.Italic -> append(plainOfInlines(node.children))
                is InlineNode.Strikethrough -> append(plainOfInlines(node.children))
                is InlineNode.Underline -> append(plainOfInlines(node.children))
                is InlineNode.Spoiler -> append(plainOfInlines(node.children))
            }
        }
    }

    fun plainText(text: String, syntax: Syntax = Syntax.MARKDOWN): String {
        val blocks = parseBlocks(text, syntax)
        val rendered = blocks.joinToString("\n\n") { b ->
            when (b) {
                is BlockNode.Paragraph -> b.lines.joinToString("\n") { plainOfInlines(it) }
                is BlockNode.Heading -> plainOfInlines(b.children)
                is BlockNode.CodeBlock -> b.code
                is BlockNode.Blockquote -> b.lines.joinToString("\n") { "> ${plainOfInlines(it)}" }
                is BlockNode.ListBlock -> b.items.mapIndexed { idx, item ->
                    val body = plainOfInlines(item.children)
                    if (b.ordered) "${if (item.marker > 0) item.marker else b.start + idx}. $body" else "- $body"
                }.joinToString("\n")
                is BlockNode.Table -> {
                    val head = b.headers.map(::plainOfInlines)
                    b.rows.mapNotNull { row ->
                        val cols = row.mapIndexedNotNull { idx, cell ->
                            val v = plainOfInlines(cell)
                            if (v.isEmpty()) null else if (idx < head.size && head[idx].isNotEmpty()) "${head[idx]}: $v" else v
                        }.joinToString(" · ")
                        cols.ifEmpty { null }
                    }.joinToString("\n")
                }
            }
        }
        return if (text.isNotBlank() && rendered.isBlank()) text else rendered
    }

    private fun splitTableRow(line: String): List<String> =
        line.trim().removePrefix("|").removeSuffix("|").split("|").map { it.trim() }

    fun parseBlocks(text: String, syntax: Syntax): List<BlockNode> {
        val lines = text.replace("\r\n", "\n").split("\n")
        val blocks = mutableListOf<BlockNode>()
        var i = 0

        fun isFenceClose(line: String, fence: String): Boolean {
            val t = line.trim()
            return t.startsWith(fence) && t.all { it == '`' }
        }

        fun isBlockStart(idx: Int): Boolean {
            val line = lines[idx]
            if (line.isBlank()) return true
            FENCE_OPEN.matchEntire(line)?.let { m ->
                val fence = m.groupValues[1]
                for (j in (idx + 1) until lines.size) {
                    if (isFenceClose(lines[j], fence)) return true
                }
                return false
            }
            if (HEADING.matches(line) || UNORDERED.matches(line) || ORDERED.matches(line)) return true
            QUOTE.matchEntire(line)?.let { m ->
                if (m.groupValues[1].isNotBlank()) return true
            }
            if ('|' in line && idx + 1 < lines.size && TABLE_SEP.matches(lines[idx + 1])) return true
            return false
        }

        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) {
                i += 1
                continue
            }
            FENCE_OPEN.matchEntire(line)?.let { m ->
                val fence = m.groupValues[1]
                val lang = m.groupValues[2]
                val closeIdx = ((i + 1) until lines.size).firstOrNull { isFenceClose(lines[it], fence) }
                if (closeIdx != null) {
                    val code = lines.subList(i + 1, closeIdx).joinToString("\n")
                    if (code.isNotEmpty()) {
                        blocks.add(BlockNode.CodeBlock(lang, code, lines.subList(i, closeIdx + 1).joinToString("\n")))
                        i = closeIdx + 1
                        continue
                    }
                }
            }
            HEADING.matchEntire(line)?.let { m ->
                val content = m.groupValues[2].replace(TRAILING_HASHES, "").trim()
                if (content.isNotEmpty()) {
                    blocks.add(BlockNode.Heading(m.groupValues[1].length, parseInlines(content, syntax)))
                    i += 1
                    continue
                }
            }
            if ('|' in line && i + 1 < lines.size && TABLE_SEP.matches(lines[i + 1])) {
                val headers = splitTableRow(line)
                val rows = mutableListOf<List<String>>()
                var j = i + 2
                while (j < lines.size) {
                    val rowLine = lines[j]
                    if (rowLine.isBlank() || '|' !in rowLine) break
                    rows.add(splitTableRow(rowLine))
                    j += 1
                }
                if (headers.isNotEmpty() && rows.isNotEmpty()) {
                    blocks.add(
                        BlockNode.Table(
                            headers.map { parseInlines(it, syntax) },
                            rows.map { r -> r.map { parseInlines(it, syntax) } },
                        ),
                    )
                    i = j
                    continue
                }
            }
            if (QUOTE.matches(line)) {
                val quoteLines = mutableListOf<String>()
                var j = i
                while (j < lines.size) {
                    val m = QUOTE.matchEntire(lines[j]) ?: break
                    quoteLines.add(m.groupValues[1])
                    j += 1
                }
                if (quoteLines.any { it.isNotBlank() }) {
                    blocks.add(BlockNode.Blockquote(quoteLines.map { parseInlines(it, syntax) }))
                    i = j
                    continue
                }
            }
            if (UNORDERED.matches(line)) {
                val items = mutableListOf<ListItem>()
                var j = i
                while (j < lines.size) {
                    val m = UNORDERED.matchEntire(lines[j]) ?: break
                    items.add(ListItem(items.size + 1, parseInlines(m.groupValues[1], syntax)))
                    j += 1
                }
                blocks.add(BlockNode.ListBlock(ordered = false, start = 1, items = items))
                i = j
                continue
            }
            ORDERED.matchEntire(line)?.let { first ->
                val start = first.groupValues[1].toIntOrNull() ?: 1
                val items = mutableListOf<ListItem>()
                var j = i
                while (j < lines.size) {
                    val m = ORDERED.matchEntire(lines[j]) ?: break
                    items.add(ListItem(m.groupValues[1].toIntOrNull() ?: (start + items.size), parseInlines(m.groupValues[2], syntax)))
                    j += 1
                }
                blocks.add(BlockNode.ListBlock(ordered = true, start = start, items = items))
                i = j
                continue
            }

            val paraLines = mutableListOf<List<InlineNode>>()
            while (i < lines.size) {
                val cur = lines[i]
                if (paraLines.isNotEmpty() && isBlockStart(i)) break
                if (cur.isBlank()) break
                paraLines.add(parseInlines(cur, syntax))
                i += 1
            }
            blocks.add(BlockNode.Paragraph(paraLines))
        }
        return blocks
    }

    private fun isWordChar(ch: Char): Boolean = ch == '_' || ch.isLetterOrDigit()
    private fun wordBoundaryBefore(s: String, idx: Int): Boolean = idx == 0 || !isWordChar(s[idx - 1])
    private fun wordBoundaryAfter(s: String, end: Int): Boolean = end >= s.length || !isWordChar(s[end])
    private fun urlBoundaryBefore(s: String, idx: Int): Boolean = idx == 0 || !s[idx - 1].isLetterOrDigit()

    private fun rawUrlPrefixLen(s: String, start: Int): Int {
        if (!urlBoundaryBefore(s, start)) return 0
        val ch = s[start]
        if (ch != 'h' && ch != 'H' && ch != 'w' && ch != 'W') return 0
        return when {
            s.startsWith("https://", start, ignoreCase = true) -> 8
            s.startsWith("http://", start, ignoreCase = true) -> 7
            s.startsWith("www.", start, ignoreCase = true) -> 4
            else -> 0
        }
    }

    private fun scanRawUrlEnd(s: String, start: Int, prefixLen: Int): Int {
        var j = start + prefixLen
        var depth = 0
        while (j < s.length) {
            val c = s[j]
            if (c.isWhitespace() || c == '<' || c == '>') break
            if (c == '(') depth += 1
            else if (c == ')') {
                if (depth == 0) break
                depth -= 1
            }
            j += 1
        }
        while (j > start && s[j - 1] in ".,;:!?\"']}") j -= 1
        return if (j > start + prefixLen) j else -1
    }

    private fun findClosingDelim(s: String, from: Int, delim: String, wordAfter: Boolean): Int {
        val single = delim.length == 1
        fun isClosingAt(pos: Int): Boolean =
            s.startsWith(delim, pos) &&
                pos > from &&
                !s[pos - 1].isWhitespace() &&
                (!single || ((pos + 1 >= s.length || s[pos + 1] != delim[0]) && s[pos - 1] != delim[0])) &&
                (!wordAfter || wordBoundaryAfter(s, pos + delim.length))

        var j = from
        while (j <= s.length - delim.length) {
            if (s[j] == '\\' && j + 1 < s.length && s[j + 1] in ESCAPABLE) {
                j += 2
                continue
            }
            if (s[j] == '`') {
                var ticks = 1
                while (j + ticks < s.length && s[j + ticks] == '`') ticks += 1
                val close = s.indexOf("`".repeat(ticks), j + ticks)
                if (close >= 0) {
                    j = close + ticks
                    continue
                }
            }
            val prefixLen = rawUrlPrefixLen(s, j)
            if (prefixLen > 0) {
                val urlEnd = scanRawUrlEnd(s, j, prefixLen)
                if (urlEnd > j) {
                    val cand = urlEnd - delim.length
                    if (cand >= j + prefixLen && isClosingAt(cand)) return cand
                    j = urlEnd
                    continue
                }
            }
            if (isClosingAt(j)) return j
            j += 1
        }
        return -1
    }

    private fun findMatchingBracket(s: String, openIdx: Int): Int {
        var depth = 0
        var j = openIdx
        while (j < s.length) {
            if (s[j] == '\\' && j + 1 < s.length) {
                j += 2
                continue
            }
            if (s[j] == '`') {
                var ticks = 1
                while (j + ticks < s.length && s[j + ticks] == '`') ticks += 1
                val close = s.indexOf("`".repeat(ticks), j + ticks)
                if (close >= 0) {
                    j = close + ticks
                    continue
                }
            }
            if (s[j] == '[') depth += 1
            else if (s[j] == ']') {
                depth -= 1
                if (depth == 0) return j
            }
            j += 1
        }
        return -1
    }

    private fun findBalancedParen(s: String, openIdx: Int): Int {
        var depth = 0
        var j = openIdx
        while (j < s.length) {
            if (s[j] == '\\' && j + 1 < s.length) {
                j += 2
                continue
            }
            if (s[j] == '(') depth += 1
            else if (s[j] == ')') {
                depth -= 1
                if (depth == 0) return j
            } else if (s[j].isWhitespace()) {
                return -1
            }
            j += 1
        }
        return -1
    }

    fun parseInlines(s: String, syntax: Syntax, insideLink: Boolean = false): List<InlineNode> {
        val out = mutableListOf<InlineNode>()
        fun pushText(chunk: String) {
            if (chunk.isEmpty()) return
            val last = out.lastOrNull()
            if (last is InlineNode.Text) {
                out[out.lastIndex] = InlineNode.Text(last.text + chunk)
            } else {
                out.add(InlineNode.Text(chunk))
            }
        }
        var i = 0
        val n = s.length
        while (i < n) {
            val ch = s[i]
            if (ch == '\\' && i + 1 < n && s[i + 1] in ESCAPABLE) {
                pushText(s[i + 1].toString())
                i += 2
                continue
            }
            val prefixLen = rawUrlPrefixLen(s, i)
            if (prefixLen > 0) {
                val urlEnd = scanRawUrlEnd(s, i, prefixLen)
                if (urlEnd > i) {
                    pushText(s.substring(i, urlEnd))
                    i = urlEnd
                    continue
                }
            }
            if (ch == '`') {
                var ticks = 1
                while (i + ticks < n && s[i + ticks] == '`') ticks += 1
                val close = s.indexOf("`".repeat(ticks), i + ticks)
                if (close > i + ticks) {
                    var code = s.substring(i + ticks, close)
                    if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.isNotBlank()) {
                        code = code.substring(1, code.length - 1)
                    }
                    if (code.isNotEmpty()) {
                        out.add(InlineNode.InlineCode(code, s.substring(i, close + ticks)))
                        i = close + ticks
                        continue
                    }
                }
            }
            if (s.startsWith("<u>", i)) {
                val close = s.indexOf("</u>", i + 3)
                if (close > i + 3) {
                    val inner = s.substring(i + 3, close)
                    if (inner.isNotBlank()) {
                        out.add(InlineNode.Underline(parseInlines(inner, syntax, insideLink)))
                        i = close + 4
                        continue
                    }
                }
            }
            if (ch == '!' && i + 1 < n && s[i + 1] == '[') {
                val cb = findMatchingBracket(s, i + 1)
                if (cb > i + 1 && cb + 1 < n && s[cb + 1] == '(') {
                    val cp = findBalancedParen(s, cb + 1)
                    if (cp > cb + 2) {
                        val alt = s.substring(i + 2, cb).trim()
                        val href = s.substring(cb + 2, cp).trim()
                        out.add(InlineNode.Image(alt, href, isSafeOutboundUrl(href)))
                        i = cp + 1
                        continue
                    }
                }
            }
            if (ch == '[') {
                val cb = findMatchingBracket(s, i)
                if (cb > i + 1 && cb + 1 < n && s[cb + 1] == '(') {
                    val cp = findBalancedParen(s, cb + 1)
                    if (cp > cb + 2) {
                        val rawLabel = s.substring(i + 1, cb)
                        val href = s.substring(cb + 2, cp).trim()
                        val children = parseInlines(rawLabel, syntax, insideLink = true)
                        val labelPlain = plainOfInlines(children).trim()
                        if (labelPlain.isNotEmpty() && href.isNotEmpty()) {
                            if (insideLink) {
                                out.addAll(children)
                            } else {
                                val safe = isSafeOutboundUrl(href)
                                out.add(InlineNode.Link(children, href, safe, safe && isMisleadingLinkLabel(labelPlain, href)))
                            }
                            i = cp + 1
                            continue
                        }
                    }
                }
            }
            if (s.startsWith("||", i) && i + 2 < n && !s[i + 2].isWhitespace()) {
                val close = findClosingDelim(s, i + 2, "||", wordAfter = false)
                if (close > i + 2) {
                    val inner = s.substring(i + 2, close)
                    if (inner.isNotBlank()) {
                        out.add(InlineNode.Spoiler(parseInlines(inner, syntax, insideLink)))
                        i = close + 2
                        continue
                    }
                }
            }
            if (s.startsWith("**", i) && i + 2 < n && !s[i + 2].isWhitespace()) {
                val close = findClosingDelim(s, i + 2, "**", wordAfter = false)
                if (close > i + 2) {
                    val inner = s.substring(i + 2, close)
                    if (inner.isNotBlank()) {
                        out.add(InlineNode.Bold(parseInlines(inner, syntax, insideLink), "**"))
                        i = close + 2
                        continue
                    }
                }
            }
            if (syntax == Syntax.MARKDOWN && s.startsWith("__", i) && wordBoundaryBefore(s, i) && i + 2 < n && !s[i + 2].isWhitespace()) {
                val close = findClosingDelim(s, i + 2, "__", wordAfter = true)
                if (close > i + 2) {
                    val inner = s.substring(i + 2, close)
                    if (inner.isNotBlank()) {
                        out.add(InlineNode.Bold(parseInlines(inner, syntax, insideLink), "__"))
                        i = close + 2
                        continue
                    }
                }
            }
            if (s.startsWith("~~", i) && i + 2 < n && !s[i + 2].isWhitespace()) {
                val close = findClosingDelim(s, i + 2, "~~", wordAfter = false)
                if (close > i + 2) {
                    val inner = s.substring(i + 2, close)
                    if (inner.isNotBlank()) {
                        out.add(InlineNode.Strikethrough(parseInlines(inner, syntax, insideLink), "~~"))
                        i = close + 2
                        continue
                    }
                }
            }
            if (syntax == Syntax.WHATSAPP && ch == '~' && (i + 1 >= n || s[i + 1] != '~') && wordBoundaryBefore(s, i) && i + 1 < n && !s[i + 1].isWhitespace()) {
                val close = findClosingDelim(s, i + 1, "~", wordAfter = true)
                if (close > i + 1) {
                    val inner = s.substring(i + 1, close)
                    if (inner.isNotBlank()) {
                        out.add(InlineNode.Strikethrough(parseInlines(inner, syntax, insideLink), "~"))
                        i = close + 1
                        continue
                    }
                }
            }
            if (ch == '*' && (i + 1 >= n || s[i + 1] != '*') && (syntax == Syntax.MARKDOWN || wordBoundaryBefore(s, i)) && i + 1 < n && !s[i + 1].isWhitespace()) {
                val close = findClosingDelim(s, i + 1, "*", wordAfter = syntax == Syntax.WHATSAPP)
                if (close > i + 1) {
                    val inner = s.substring(i + 1, close)
                    if (inner.isNotBlank()) {
                        val children = parseInlines(inner, syntax, insideLink)
                        out.add(if (syntax == Syntax.WHATSAPP) InlineNode.Bold(children, "*") else InlineNode.Italic(children, "*"))
                        i = close + 1
                        continue
                    }
                }
            }
            if (ch == '_' && (i + 1 >= n || s[i + 1] != '_') && wordBoundaryBefore(s, i) && i + 1 < n && !s[i + 1].isWhitespace()) {
                val close = findClosingDelim(s, i + 1, "_", wordAfter = true)
                if (close > i + 1) {
                    val inner = s.substring(i + 1, close)
                    if (inner.isNotBlank()) {
                        out.add(InlineNode.Italic(parseInlines(inner, syntax, insideLink), "_"))
                        i = close + 1
                        continue
                    }
                }
            }
            pushText(ch.toString())
            i += 1
        }
        return out
    }
}

/**
 * Renders chat and draft messages using the room's verified `formatting` contract (`ChatFormatting`), preserving
 * auto-detected links, `@mentions`, and visible link destinations on approval drafts.
 */
@Composable
internal fun ChatFormattedText(
    text: String,
    formatting: List<String>,
    channel: String?,
    style: TextStyle,
    ink: Color,
    linkColour: Color,
    mentionColour: Color,
    mentions: List<ChatMessage.Mention> = emptyList(),
    showLinkDestinations: Boolean = false,
    addresses: List<String> = emptyList(),
    modifier: Modifier = Modifier,
) {
    val open by rememberUpdatedState(LocalOpenLink.current)
    val openLink: (String) -> Unit = remember { { url -> open(url) } }
    val brand = Brand.current
    val supported = remember(formatting) { formatting.toSet() }
    val syntax = remember(channel) { ChatFormatting.syntaxForChannel(channel) }
    val blocks = remember(text, syntax, supported) {
        if (supported.isEmpty() || !ChatFormatting.mayContainFormatting(text)) emptyList()
        else ChatFormatting.parseBlocksCached(text, syntax)
    }
    val hasVisualBlocks = remember(blocks, supported) {
        blocks.any { b ->
            when (b) {
                is ChatFormatting.BlockNode.Blockquote -> "blockquote" in supported
                is ChatFormatting.BlockNode.CodeBlock -> "code_block" in supported
                is ChatFormatting.BlockNode.ListBlock -> if (b.ordered) "ordered_list" in supported else "unordered_list" in supported
                is ChatFormatting.BlockNode.Heading -> "headers" in supported || "bold" in supported
                is ChatFormatting.BlockNode.Table -> true
                is ChatFormatting.BlockNode.Paragraph -> false
            }
        }
    }
    if (!hasVisualBlocks) {
        val annotated = remember(text, supported, syntax, linkColour, mentionColour, mentions, showLinkDestinations, addresses, brand.muted, ink) {
            buildFormattedAnnotatedStringCached(
                text = text,
                supported = supported,
                syntax = syntax,
                linkColour = linkColour,
                mentionColour = mentionColour,
                mutedColour = brand.muted,
                ink = ink,
                mentions = mentions,
                showLinkDestinations = showLinkDestinations,
                openLink = openLink,
                preParsedBlocks = blocks.takeIf { it.isNotEmpty() },
            ).withWrittenLinks(addresses, linkColour, openLink)
        }
        BasicText(annotated, modifier = modifier, style = style)
        return
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        blocks.forEach { block ->
            when (block) {
                is ChatFormatting.BlockNode.Paragraph -> {
                    val annotated = remember(block, supported, linkColour, mentionColour, mentions, showLinkDestinations, addresses, brand.muted, ink) {
                        renderLinesAnnotated(block.lines, supported, linkColour, mentionColour, brand.muted, ink, mentions, showLinkDestinations, openLink)
                            .withWrittenLinks(addresses, linkColour, openLink)
                    }
                    BasicText(annotated, style = style)
                }
                is ChatFormatting.BlockNode.Heading -> {
                    val lines = listOf(if ("headers" in supported || "bold" in supported) listOf(ChatFormatting.InlineNode.Bold(block.children)) else block.children)
                    val annotated = remember(lines, supported, linkColour, mentionColour, mentions, showLinkDestinations, addresses, brand.muted, ink) {
                        renderLinesAnnotated(lines, supported, linkColour, mentionColour, brand.muted, ink, mentions, showLinkDestinations, openLink)
                            .withWrittenLinks(addresses, linkColour, openLink)
                    }
                    BasicText(annotated, style = style)
                }
                is ChatFormatting.BlockNode.CodeBlock -> {
                    if ("code_block" in supported) {
                        Box(
                            Modifier
                                .clip(RoundedCornerShape(Brand.control))
                                .background(ink.copy(alpha = 0.08f))
                                .padding(horizontal = 8.dp, vertical = 6.dp),
                        ) {
                            BasicText(block.code, style = style.copy(fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 19.sp))
                        }
                    } else {
                        BasicText(block.raw, style = style)
                    }
                }
                is ChatFormatting.BlockNode.Blockquote -> {
                    val annotated = remember(block, supported, linkColour, mentionColour, mentions, showLinkDestinations, addresses, brand.muted, ink) {
                        renderLinesAnnotated(block.lines, supported, linkColour, mentionColour, brand.muted, ink, mentions, showLinkDestinations, openLink)
                            .withWrittenLinks(addresses, linkColour, openLink)
                    }
                    val barColor = ink.copy(alpha = 0.35f)
                    Box(
                        if ("blockquote" in supported) {
                            Modifier
                                .drawBehind {
                                    drawLine(barColor, Offset(0f, 0f), Offset(0f, size.height), strokeWidth = 3.dp.toPx())
                                }
                                .padding(start = 10.dp)
                        } else Modifier,
                    ) {
                        BasicText(annotated, style = style)
                    }
                }
                is ChatFormatting.BlockNode.ListBlock -> {
                    val isRich = if (block.ordered) "ordered_list" in supported else "unordered_list" in supported
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        block.items.forEachIndexed { idx, item ->
                            val prefix = if (block.ordered) "${if (item.marker > 0) item.marker else block.start + idx}." else if (isRich) "•" else "-"
                            val annotated = remember(item, supported, linkColour, mentionColour, mentions, showLinkDestinations, addresses, brand.muted, ink) {
                                renderLinesAnnotated(listOf(item.children), supported, linkColour, mentionColour, brand.muted, ink, mentions, showLinkDestinations, openLink)
                                    .withWrittenLinks(addresses, linkColour, openLink)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                BasicText(prefix, style = style.copy(color = ink.copy(alpha = 0.7f)))
                                BasicText(annotated, style = style)
                            }
                        }
                    }
                }
                is ChatFormatting.BlockNode.Table -> {
                    val head = block.headers.map(ChatFormatting::plainOfInlines)
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        block.rows.forEach { row ->
                            val line = row.mapIndexedNotNull { idx, cell ->
                                val v = ChatFormatting.plainOfInlines(cell)
                                if (v.isEmpty()) null else if (idx < head.size && head[idx].isNotEmpty()) "${head[idx]}: $v" else v
                            }.joinToString(" · ")
                            if (line.isNotEmpty()) BasicText(line, style = style)
                        }
                    }
                }
            }
        }
    }
}

/**
 * Bounded LRU-cached variant of `buildFormattedAnnotatedString` so `LazyColumn` scroll flings at 60/120fps reuse
 * already-built `AnnotatedString`s across composition recycles without retaining composition click lambdas.
 */
internal fun buildFormattedAnnotatedStringCached(
    text: String,
    supported: Set<String>,
    syntax: ChatFormatting.Syntax,
    linkColour: Color,
    mentionColour: Color,
    mutedColour: Color,
    ink: Color,
    mentions: List<ChatMessage.Mention>,
    showLinkDestinations: Boolean,
    openLink: (String) -> Unit,
    preParsedBlocks: List<ChatFormatting.BlockNode>? = null,
): AnnotatedString {
    val supportedKey = if (supported.isEmpty()) "" else supported.sorted().joinToString(",")
    val mentionKey = if (mentions.isEmpty()) "" else mentions.joinToString("\u001F") { it.name }
    val key = "${syntax.ordinal}|$supportedKey|${linkColour.value}|${mentionColour.value}|${mutedColour.value}|${ink.value}|$showLinkDestinations|$mentionKey|$text"
    ChatFormatting.cachedAnnotated(key)?.let { return it }
    val built = buildFormattedAnnotatedString(
        text = text,
        supported = supported,
        syntax = syntax,
        linkColour = linkColour,
        mentionColour = mentionColour,
        mutedColour = mutedColour,
        ink = ink,
        mentions = mentions,
        showLinkDestinations = showLinkDestinations,
        openLink = openLink,
        preParsedBlocks = preParsedBlocks,
    )
    if (built.getLinkAnnotations(0, built.length).isEmpty()) {
        ChatFormatting.putCachedAnnotated(key, built)
    }
    return built
}

internal fun buildFormattedAnnotatedString(
    text: String,
    supported: Set<String>,
    syntax: ChatFormatting.Syntax,
    linkColour: Color,
    mentionColour: Color,
    mutedColour: Color,
    ink: Color,
    mentions: List<ChatMessage.Mention>,
    showLinkDestinations: Boolean,
    openLink: (String) -> Unit,
    preParsedBlocks: List<ChatFormatting.BlockNode>? = null,
): AnnotatedString {
    if (supported.isEmpty() || !ChatFormatting.mayContainFormatting(text)) {
        return plainLinkedAnnotated(text, linkColour, mentionColour, mentions, openLink)
    }
    val blocks = preParsedBlocks ?: ChatFormatting.parseBlocksCached(text, syntax)
    val built = buildAnnotatedString {
        blocks.forEachIndexed { idx, b ->
            if (idx > 0) append("\n\n")
            when (b) {
                is ChatFormatting.BlockNode.Paragraph ->
                    append(renderLinesAnnotated(b.lines, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink))
                is ChatFormatting.BlockNode.Heading -> {
                    val nodes = if ("headers" in supported || "bold" in supported) listOf(ChatFormatting.InlineNode.Bold(b.children)) else b.children
                    append(renderLinesAnnotated(listOf(nodes), supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink))
                }
                is ChatFormatting.BlockNode.CodeBlock -> {
                    val start = length
                    if ("code_block" in supported) {
                        append(b.code)
                        addStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = ink.copy(alpha = 0.08f)), start, length)
                    } else {
                        append(b.raw)
                    }
                }
                is ChatFormatting.BlockNode.Blockquote -> {
                    b.lines.forEachIndexed { li, l ->
                        if (li > 0) append("\n")
                        append(if ("blockquote" in supported) "┃ " else "> ")
                        append(renderLinesAnnotated(listOf(l), supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink))
                    }
                }
                is ChatFormatting.BlockNode.ListBlock -> {
                    val isRich = if (b.ordered) "ordered_list" in supported else "unordered_list" in supported
                    b.items.forEachIndexed { ii, item ->
                        if (ii > 0) append("\n")
                        append(if (b.ordered) "${if (item.marker > 0) item.marker else b.start + ii}. " else if (isRich) "• " else "- ")
                        append(renderLinesAnnotated(listOf(item.children), supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink))
                    }
                }
                is ChatFormatting.BlockNode.Table -> {
                    val head = b.headers.map(ChatFormatting::plainOfInlines)
                    append(
                        b.rows.mapNotNull { row ->
                            val cols = row.mapIndexedNotNull { ci, cell ->
                                val v = ChatFormatting.plainOfInlines(cell)
                                if (v.isEmpty()) null else if (ci < head.size && head[ci].isNotEmpty()) "${head[ci]}: $v" else v
                            }.joinToString(" · ")
                            cols.ifEmpty { null }
                        }.joinToString("\n"),
                    )
                }
            }
        }
    }
    return if (text.isNotBlank() && built.text.isBlank()) {
        plainLinkedAnnotated(text, linkColour, mentionColour, mentions, openLink)
    } else {
        built
    }
}

private fun renderLinesAnnotated(
    lines: List<List<ChatFormatting.InlineNode>>,
    supported: Set<String>,
    linkColour: Color,
    mentionColour: Color,
    mutedColour: Color,
    ink: Color,
    mentions: List<ChatMessage.Mention>,
    showLinkDestinations: Boolean,
    openLink: (String) -> Unit,
): AnnotatedString = buildAnnotatedString {
    lines.forEachIndexed { idx, line ->
        if (idx > 0) append("\n")
        for (node in line) {
            appendInline(node, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink)
        }
    }
}

private fun AnnotatedString.Builder.appendInline(
    node: ChatFormatting.InlineNode,
    supported: Set<String>,
    linkColour: Color,
    mentionColour: Color,
    mutedColour: Color,
    ink: Color,
    mentions: List<ChatMessage.Mention>,
    showLinkDestinations: Boolean,
    openLink: (String) -> Unit,
) {
    when (node) {
        is ChatFormatting.InlineNode.Text -> append(plainLinkedAnnotated(node.text, linkColour, mentionColour, mentions, openLink))
        is ChatFormatting.InlineNode.InlineCode -> {
            if ("inline_code" in supported) {
                val start = length
                append(node.text)
                addStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = ink.copy(alpha = 0.08f)), start, length)
            } else {
                append(node.raw)
            }
        }
        is ChatFormatting.InlineNode.Bold -> {
            if ("bold" in supported) {
                val start = length
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                addStyle(SpanStyle(fontWeight = FontWeight.Bold), start, length)
            } else {
                append(node.delim)
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                append(node.delim)
            }
        }
        is ChatFormatting.InlineNode.Italic -> {
            if ("italic" in supported) {
                val start = length
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                addStyle(SpanStyle(fontStyle = FontStyle.Italic), start, length)
            } else {
                append(node.delim)
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                append(node.delim)
            }
        }
        is ChatFormatting.InlineNode.Strikethrough -> {
            if ("strikethrough" in supported) {
                val start = length
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), start, length)
            } else {
                append(node.delim)
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                append(node.delim)
            }
        }
        is ChatFormatting.InlineNode.Underline -> {
            if ("underline" in supported) {
                val start = length
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                addStyle(SpanStyle(textDecoration = TextDecoration.Underline), start, length)
            } else {
                append("<u>")
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                append("</u>")
            }
        }
        is ChatFormatting.InlineNode.Spoiler -> {
            if ("spoiler" in supported) {
                val start = length
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                addStyle(SpanStyle(background = ink.copy(alpha = 0.14f)), start, length)
            } else {
                append("||")
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                append("||")
            }
        }
        is ChatFormatting.InlineNode.Image -> {
            append(plainLinkedAnnotated(ChatFormatting.imageAsPlain(node.alt, node.href, node.safe), linkColour, mentionColour, emptyList(), openLink))
        }
        is ChatFormatting.InlineNode.Link -> {
            if ("inline_link" in supported && node.safe && !node.misleading) {
                val start = length
                node.children.forEach { appendInline(it, supported, linkColour, mentionColour, mutedColour, ink, mentions, showLinkDestinations, openLink) }
                val look = TextLinkStyles(SpanStyle(color = linkColour, textDecoration = TextDecoration.Underline))
                addLink(LinkAnnotation.Clickable(node.href, look) { openLink(node.href) }, start, length)
                if (showLinkDestinations) {
                    val suffix = ChatFormatting.approvalDestinationSuffix(
                        ChatFormatting.plainOfInlines(node.children),
                        node.href,
                    )
                    if (suffix != null) {
                        val sStart = length
                        append(suffix)
                        addStyle(SpanStyle(color = mutedColour), sStart, length)
                    }
                }
            } else {
                val plain = ChatFormatting.linkAsPlain(ChatFormatting.plainOfInlines(node.children), node.href, node.safe)
                append(plainLinkedAnnotated(plain, linkColour, mentionColour, mentions, openLink))
            }
        }
    }
}

private fun mayContainWebLink(words: String): Boolean =
    words.contains("://") || words.contains("www.", ignoreCase = true)

private fun plainLinkedAnnotated(
    words: String,
    linkColour: Color,
    mentionColour: Color,
    mentions: List<ChatMessage.Mention>,
    openLink: (String) -> Unit,
): AnnotatedString {
    val hasLinks = mayContainWebLink(words)
    if (mentions.isEmpty() && !hasLinks) return AnnotatedString(words)
    return buildAnnotatedString {
        if (mentions.isEmpty()) {
            append(words)
        } else {
            for (run in mentionRuns(words, mentions)) {
                val start = length
                append(run.text)
                if (run.isMention) {
                    addStyle(SpanStyle(color = mentionColour, fontWeight = FontWeight.SemiBold), start, length)
                }
            }
        }
        if (hasLinks) {
            val look = TextLinkStyles(SpanStyle(color = linkColour, textDecoration = TextDecoration.Underline))
            for ((at, address) in webLinks(words)) {
                addLink(LinkAnnotation.Clickable(address, look) { openLink(address) }, at.first, at.last + 1)
            }
        }
    }
}
