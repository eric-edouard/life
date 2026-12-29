package com.ericedouard.life.ui

import android.util.LruCache
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val LIVE_INTERVAL_NANOS = 33_000_000L
private const val SETTLED_CACHE_LIMIT = 200
private val settledMarkdownCache = LruCache<String, List<MarkdownBlock>>(256)

private fun cachedMarkdownBlocks(words: String): List<MarkdownBlock> {
    settledMarkdownCache.get(words)?.let { return it }
    return Markdown.blocks(words).also { settledMarkdownCache.put(words, it) }
}

/** Coalesces rapid live-streaming Markdown updates to ~30 fps without starving continuous token streams. */
private class LiveMarkdownThrottle(private val scope: CoroutineScope) {
    var throttled by mutableStateOf("")
        private set
    private var latest = ""
    private var lastFlushNanos: Long? = null
    private var pending: Job? = null

    fun submit(text: String) {
        latest = text
        val now = System.nanoTime()
        val last = lastFlushNanos
        if (last == null || now - last >= LIVE_INTERVAL_NANOS) {
            pending?.cancel()
            pending = null
            throttled = text
            lastFlushNanos = now
        } else if (pending == null) {
            val remainingMs = ((LIVE_INTERVAL_NANOS - (now - last)) / 1_000_000L).coerceAtLeast(1L)
            pending = scope.launch {
                delay(remainingMs)
                throttled = latest
                lastFlushNanos = System.nanoTime()
                pending = null
            }
        }
    }

    fun cancel() {
        pending?.cancel()
        pending = null
        throttled = ""
        lastFlushNanos = null
    }
}

/** Life's Markdown, drawn: an answer with the look he set, anything else (a card's context) in the app's own. Its words can
 * be selected and its links open, except while they still come in (`isLive`): half an address leads elsewhere. */
@Composable
fun MarkdownWords(words: String, isAnswer: Boolean = false, isLive: Boolean = false) {
    val look = if (isAnswer) answerLook() else contextLook()
    if (!isLive) {
        val blocks = remember(words) { cachedMarkdownBlocks(words) }
        SelectionContainer { Blocks(blocks, look, opensLinks = true) }
        return
    }
    LiveMarkdownWords(words, look)
}

@Composable
private fun LiveMarkdownWords(words: String, look: WordsLook) {
    val scope = rememberCoroutineScope()
    val throttle = remember(scope) { LiveMarkdownThrottle(scope) }
    val settledCache = remember {
        object : LinkedHashMap<String, List<MarkdownBlock>>(32, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, List<MarkdownBlock>>?): Boolean =
                size > SETTLED_CACHE_LIMIT
        }
    }
    LaunchedEffect(words) { throttle.submit(words) }
    DisposableEffect(throttle) { onDispose { throttle.cancel() } }

    val source = throttle.throttled.ifEmpty { words }
    val blocks = remember(source) {
        val (settled, active) = splitStreamingBlocks(source)
        buildList {
            for (chunk in settled) {
                addAll(settledCache.getOrPut(chunk) { Markdown.blocks(chunk) })
            }
            if (active.isNotEmpty()) addAll(streamingBlocks(active))
        }
    }
    Blocks(blocks, look, opensLinks = false)
}

/** A record's words exactly as written, with Copy under them (issue #4654): no Markdown is read in what someone else wrote. Their
 * web addresses and Life's own links open, unless `hasLinks` is false. */
@Composable
fun WrittenWords(words: String, hasLinks: Boolean = true) = Column {
    val runs = remember(words, hasLinks) { writtenPieces(words, hasLinks).map { Inline(it.text, link = it.link, goesTo = it.goesTo) } }
    SelectionContainer { Words(runs, contextLook(), opensLinks = true) }
    UnderWords { CopyButton(words) }
}

/** How a passage is drawn: its styles, and the gaps between its blocks, in dp. */
private class WordsLook(
    val body: TextStyle, val strong: SpanStyle, val code: TextStyle, val source: TextStyle, val title: (Int) -> TextStyle,
    val gap: Dp, val beforeTitle: Dp, val afterTitle: Dp, val itemGap: Dp, val markerGap: Dp,
) {
    fun between(before: MarkdownBlock, after: MarkdownBlock): Dp = when {
        after is MarkdownBlock.Title -> beforeTitle
        before is MarkdownBlock.Title -> afterTitle
        else -> gap
    } + if (before is MarkdownBlock.Space) 8.dp else 0.dp
}

@Composable
private fun answerLook(): WordsLook {
    val design = LocalDesign.current
    val ink = body(Brand.current.ink)
    return WordsLook(
        body = ink.sized(design[DesignBasic.AnswerSize], design[DesignBasic.AnswerLineSpacing], design[DesignBasic.AnswerWeight]),
        strong = SpanStyle(fontSize = design[DesignBasic.StrongSize].sp, fontWeight = FontWeight(design[DesignBasic.StrongWeight].toInt())),
        code = ink.copy(fontFamily = Brand.mono).sized(design[DesignBasic.CodeSize], design[DesignBasic.CodeLineSpacing], design[DesignBasic.CodeWeight]),
        source = body(Brand.current.muted).sized(design[DesignBasic.CaptionSize], design[DesignBasic.CaptionLineSpacing], design[DesignBasic.CaptionWeight]),
        title = { level ->
            when (level) {
                1 -> ink.sized(design[DesignBasic.Heading1Size], design[DesignBasic.Heading1LineSpacing], design[DesignBasic.Heading1Weight])
                2 -> ink.sized(design[DesignBasic.Heading2Size], design[DesignBasic.Heading2LineSpacing], design[DesignBasic.Heading2Weight])
                else -> ink.sized(design[DesignBasic.Heading3Size], design[DesignBasic.Heading3LineSpacing], design[DesignBasic.Heading3Weight])
            }
        },
        gap = design[DesignBasic.ParagraphGap].dp, beforeTitle = design[DesignBasic.HeadingBefore].dp, afterTitle = design[DesignBasic.HeadingAfter].dp,
        itemGap = design[DesignBasic.ListItemGap].dp, markerGap = design[DesignBasic.ListMarkerGap].dp,
    )
}

@Composable
private fun contextLook(): WordsLook {
    val ink = body(Brand.current.ink)
    return WordsLook(
        body = ink, strong = SpanStyle(fontWeight = FontWeight.SemiBold), code = small(Brand.current.ink).copy(fontFamily = Brand.mono),
        source = small(Brand.current.muted), title = { heading(ink.color) },
        gap = 8.dp, beforeTitle = 8.dp, afterTitle = 8.dp, itemGap = 4.dp, markerGap = 8.dp,
    )
}

@Composable
private fun Blocks(blocks: List<MarkdownBlock>, look: WordsLook, opensLinks: Boolean) = Column {
    blocks.forEachIndexed { at, block ->
        val top = Modifier.padding(top = if (at == 0) 0.dp else look.between(blocks[at - 1], block))
        when (block) {
            is MarkdownBlock.Title -> WrittenText(
                styled(block.words, look.title(block.level), look.copyStrong(look.title(block.level)), look, opensLinks),
                top.semantics { heading() }, look.title(block.level), isLive = !opensLinks,
            )
            is MarkdownBlock.Words -> Words(block.words, look, opensLinks, top)
            is MarkdownBlock.Items -> Items(block.items, look, opensLinks, top)
            is MarkdownBlock.Quote -> Quote(block, look, opensLinks, top)
            is MarkdownBlock.CodeLines -> Column(
                top.fillMaxWidth().background(Brand.current.card, RoundedCornerShape(Brand.control)).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                WrittenText(AnnotatedString(block.code), Modifier, look.code, isLive = !opensLinks)
                if (opensLinks) DisableSelection {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        CopyButton(block.code, "Copy")
                    }
                }
            }
            is MarkdownBlock.Table -> Table(block, look, opensLinks, top)
            MarkdownBlock.Space -> {}
        }
    }
}

@Composable
private fun Words(words: List<Inline>, look: WordsLook, opensLinks: Boolean, modifier: Modifier = Modifier) =
    WrittenText(styled(words, look, opensLinks), modifier, look.body, isLive = !opensLinks)

/** One column for every marker, so the words after `9.` and `10.` line up. */
@Composable
private fun Items(items: List<ListEntry>, look: WordsLook, opensLinks: Boolean, modifier: Modifier = Modifier) {
    val muted = look.body.copy(color = Brand.current.muted)
    val measurer = rememberTextMeasurer()
    val markers = remember(items, muted, measurer) { items.maxOf { measurer.measure(it.marker, muted).size.width } }
    Column(modifier, Arrangement.spacedBy(look.itemGap)) {
        for (item in items) {
            // Read as one: "3. Call".
            Row(Modifier.semantics(mergeDescendants = true) {}) {
                val said = when (item.marker) {
                    Markdown.CHECKED -> "Done"
                    Markdown.UNCHECKED -> "Not done"
                    else -> null
                }
                // A selection takes the words alone: the marker would copy as a line of its own.
                DisableSelection {
                    BasicText(
                        item.marker,
                        Modifier.alignByBaseline().width(with(LocalDensity.current) { markers.toDp() }).semantics { said?.let { contentDescription = it } },
                        style = muted, softWrap = false,
                    )
                }
                Column(Modifier.alignByBaseline().weight(1f).padding(start = look.markerGap), Arrangement.spacedBy(look.itemGap)) {
                    Words(item.words, look, opensLinks)
                    if (item.items.isNotEmpty()) Items(item.items, look, opensLinks)
                }
            }
        }
    }
}

/** A quote stands apart from Life's words: a quiet bar at its left, and where it came from under it. */
@Composable
private fun Quote(quote: MarkdownBlock.Quote, look: WordsLook, opensLinks: Boolean, modifier: Modifier) = Column(modifier, Arrangement.spacedBy(4.dp)) {
    val muted = Brand.current.muted
    Row(Modifier.height(IntrinsicSize.Min)) {
        Box(Modifier.width(2.dp).fillMaxHeight().background(muted, CircleShape))
        Words(quote.words, look, opensLinks, Modifier.padding(start = 12.dp))
    }
    quote.source?.let { source ->
        Row(Modifier.padding(start = 14.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
            sourceIcon(source)?.let { Icon(painterResource(it), contentDescription = null, Modifier.size(14.dp), tint = muted) }
            BasicText(styled(source, look.source, look.strong, look, opensLinks), style = look.source)
        }
    }
}

/** Columns of one width; in large text each row is a list of its cells, each under its column's name. */
@Composable
private fun Table(table: MarkdownBlock.Table, look: WordsLook, opensLinks: Boolean, modifier: Modifier) {
    val head = table.head.map { cell -> cell.map { it.copy(isBold = true) } }
    // A table still coming in has only its head.
    if (isLargeText && table.rows.isEmpty()) return Column(modifier, Arrangement.spacedBy(look.itemGap)) { for (cell in head) Words(cell, look, opensLinks) }
    if (isLargeText) {
        return Column(modifier, Arrangement.spacedBy(look.gap)) {
            for (row in table.rows) Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(look.itemGap)) {
                row.forEachIndexed { at, cell ->
                    Words(head.getOrNull(at)?.takeIf { it.isNotEmpty() }?.plus(Inline(": ", isBold = true)).orEmpty() + cell, look, opensLinks)
                }
            }
        }
    }
    Column(modifier, Arrangement.spacedBy(look.itemGap)) {
        for (row in listOf(head) + table.rows) Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, Arrangement.spacedBy(16.dp)) {
            for (cell in row) Words(cell, look, opensLinks, Modifier.weight(1f))
        }
    }
}

/** The channel a quote came by, from the message its source opens (`life:msg:<source>|<id>`), else from its words. */
internal fun sourceIcon(source: List<Inline>): Int? {
    val message = source.firstNotNullOfOrNull { it.link }?.let(::decodeLinkComponent)?.takeIf { it.startsWith("life:msg:") }
    val named = message?.removePrefix("life:msg:")?.substringBefore('|') ?: source.joinToString("") { it.text }
    val words = named.lowercase().split(Regex("\\P{L}+")).toSet()
    return when {
        words.any { it in MAILS } -> R.drawable.ic_mail
        words.any { it in HEARD } -> R.drawable.ic_wave
        message != null || words.any { it in CHATS } -> R.drawable.ic_chat
        else -> null
    }
}

private val MAILS = setOf("mail", "gmail", "email")
private val HEARD = setOf("voice", "pendant", "episode", "heard")
private val CHATS = setOf("chat", "whatsapp", "line", "linkedin", "imessage", "messages", "telegram", "signal", "messenger", "instagram", "sms")

/** In a heading, bold words are the heading's own weight. */
private fun WordsLook.copyStrong(title: TextStyle) = strong.copy(fontSize = title.fontSize, fontWeight = title.fontWeight)

@Composable
private fun styled(runs: List<Inline>, look: WordsLook, opensLinks: Boolean) = styled(runs, look.body, look.strong, look, opensLinks)

/** The runs as Compose draws them. A link's words are only words: where it really goes is said after them, read before he taps. */
@Composable
private fun styled(runs: List<Inline>, base: TextStyle, strong: SpanStyle, look: WordsLook, opensLinks: Boolean): AnnotatedString {
    val brand = Brand.current
    val open = LocalOpenLink.current
    val linked = SpanStyle(color = brand.ai, textDecoration = TextDecoration.Underline)
    return remember(runs, base, strong, look.code, linked, brand.muted, opensLinks, open) {
        buildAnnotatedString {
            fun add(run: Inline) {
                var style = SpanStyle()
                if (run.isBold) style = style.merge(strong)
                if (run.isItalic) style = style.merge(SpanStyle(fontStyle = FontStyle.Italic))
                if (run.isStruck) style = style.merge(SpanStyle(textDecoration = TextDecoration.LineThrough))
                if (run.isCode) style = style.merge(SpanStyle(fontFamily = look.code.fontFamily, fontSize = look.code.fontSize))
                withStyle(style) { append(run.text) }
            }
            var at = 0
            while (at < runs.size) {
                val first = runs[at]
                val address = first.link
                if (address == null) {
                    add(first)
                    at++
                    continue
                }
                val whole = runs.drop(at).takeWhile { it.link == address && it.goesTo == first.goesTo }
                fun addLink() {
                    whole.forEach(::add)
                    if (!opensLinks && address == "https://streaming.invalid") return
                    first.goesTo?.let { withStyle(SpanStyle(color = brand.muted, textDecoration = TextDecoration.None)) { append(" ($it)") } }
                }
                if (opensLinks) withLink(LinkAnnotation.Clickable(address, TextLinkStyles(linked)) { open(address) }) { addLink() }
                else withStyle(linked) { addLink() }
                at += whole.size
            }
        }
    }
}
