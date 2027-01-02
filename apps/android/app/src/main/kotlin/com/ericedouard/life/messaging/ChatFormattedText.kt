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

private const val ANNOTATED_CACHE_LIMIT = 512

private val annotatedCache = object : LinkedHashMap<String, AnnotatedString>(128, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, AnnotatedString>?): Boolean =
        size > ANNOTATED_CACHE_LIMIT
}

private fun cachedAnnotated(key: String): AnnotatedString? = synchronized(annotatedCache) { annotatedCache[key] }

private fun putCachedAnnotated(key: String, value: AnnotatedString) {
    synchronized(annotatedCache) {
        annotatedCache[key] = value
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
    addresses: List<String>? = null,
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
    cachedAnnotated(key)?.let { return it }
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
        putCachedAnnotated(key, built)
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
