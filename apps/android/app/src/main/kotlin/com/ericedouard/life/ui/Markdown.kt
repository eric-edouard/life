package com.ericedouard.life.ui

import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableBody
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableHead
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.node.BlockQuote
import org.commonmark.node.Code
import org.commonmark.node.Emphasis
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.HardLineBreak
import org.commonmark.node.Heading
import org.commonmark.node.HtmlInline
import org.commonmark.node.Image
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.Link
import org.commonmark.node.LinkReferenceDefinition
import org.commonmark.node.ListBlock
import org.commonmark.node.Node
import org.commonmark.node.OrderedList
import org.commonmark.node.Paragraph
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.StrongEmphasis
import org.commonmark.node.Text
import org.commonmark.node.ThematicBreak
import org.commonmark.parser.IncludeSourceSpans
import org.commonmark.parser.Parser

/** A run of words in one style, where it leads when it is a link, and that said after it (`WordPiece.goesTo`). */
data class Inline(
    val text: String, val isBold: Boolean = false, val isItalic: Boolean = false, val isStruck: Boolean = false, val isCode: Boolean = false,
    val link: String? = null, val goesTo: String? = null,
)

/** An item of a list: its marker (`•`, `3.`, or a box, `☐` or `☑`), its words, and its own items, one level deep (deeper ones follow flat). */
data class ListEntry(val marker: String, val words: List<Inline>, val items: List<ListEntry> = emptyList())

/** A block of Life's Markdown as it is drawn. */
sealed interface MarkdownBlock {
    data class Title(val level: Int, val words: List<Inline>) : MarkdownBlock
    data class Words(val words: List<Inline>) : MarkdownBlock
    data class Items(val items: List<ListEntry>) : MarkdownBlock

    /** A message someone wrote, and the `*…*` line after it that says whose and where. */
    data class Quote(val words: List<Inline>, val source: List<Inline>?) : MarkdownBlock
    data class CodeLines(val code: String) : MarkdownBlock
    data class Table(val head: List<List<Inline>>, val rows: List<List<List<Inline>>>) : MarkdownBlock

    /** `---`: a space, no line. */
    data object Space : MarkdownBlock
}

/** Life's Markdown read into the blocks `MarkdownWords` draws: the iPhone's `ContextMarkdown`, with its cases as tests. An image is
 * a link to it and is never fetched, HTML is its text (`<br>` breaks the line), code stays literal, but for an address alone in it, which opens. */
object Markdown {
    // HTML starts no block, so it is read as words among words. Words from anywhere come here: nesting is bounded.
    private val parser = Parser.builder()
        .extensions(listOf(TablesExtension.create(), TaskListItemsExtension.create(), StrikethroughExtension.create()))
        .enabledBlockTypes(
            setOf(Heading::class.java, ThematicBreak::class.java, FencedCodeBlock::class.java, BlockQuote::class.java, ListBlock::class.java, IndentedCodeBlock::class.java),
        )
        .includeSourceSpans(IncludeSourceSpans.BLOCKS).maxOpenBlockParsers(MAX_NESTING).maxInlineNesting(MAX_NESTING).build()

    fun blocks(markdown: String): List<MarkdownBlock> {
        val nodes = document(markdown).kids
        val blocks = mutableListOf<MarkdownBlock>()
        var at = 0
        while (at < nodes.size) {
            val node = nodes[at++]
            if (node is BlockQuote) {
                val quote = quoted(node)
                // `> words`, a blank line, then `*source*`: the source is the paragraph after the quote.
                val after = if (quote.source == null) nodes.getOrNull(at)?.let(::sourceLine) else null
                if (after != null) at++
                blocks += quote.copy(source = quote.source ?: after)
            } else {
                block(node)?.let(blocks::add)
            }
        }
        return blocks
    }

    /** The words as he reads them, without Markdown's marks, each web link's address after its words: what Copy takes. */
    fun plainText(markdown: String): String {
        fun words(runs: List<Inline>) = runs.withIndex().joinToString("") { (at, run) ->
            val isWhole = runs.getOrNull(at + 1)?.link != run.link
            val isAddress = run.link in listOf("", "https://", "http://").map { it + run.text }
            if (run.link?.startsWith("http", ignoreCase = true) == true && isWhole && !isAddress) "${run.text} (${run.link})" else run.text
        }
        fun lines(items: List<ListEntry>, indent: String = ""): List<String> =
            items.flatMap { listOf("$indent${it.marker} ${words(it.words)}") + lines(it.items, "$indent  ") }
        return blocks(markdown).mapNotNull { block ->
            when (block) {
                is MarkdownBlock.Title -> words(block.words)
                is MarkdownBlock.Words -> words(block.words)
                is MarkdownBlock.Items -> lines(block.items).joinToString("\n")
                is MarkdownBlock.Quote -> listOfNotNull(block.words, block.source).joinToString("\n", transform = ::words)
                is MarkdownBlock.CodeLines -> block.code
                is MarkdownBlock.Table -> (listOf(block.head) + block.rows).joinToString("\n") { it.joinToString("\t", transform = ::words) }
                MarkdownBlock.Space -> null
            }
        }.joinToString("\n\n")
    }

    /** Markdown starts a list right under a line of words only when it starts at 1, so `**Later**` then `4. Call` reads as one
     * paragraph. The blank line such a list needs is added, and the text read again. */
    private fun document(markdown: String): Node {
        val written = withLostLines(markdown.withoutTurning())
        val read = parser.parse(written)
        val lines = written.lines()
        val starts = continuationLines(read).filter { line -> lines.getOrNull(line)?.let { listStart.matchesAt(it, 0) } == true }.toSet()
        if (starts.isEmpty()) return read
        return parser.parse(lines.flatMapIndexed { at, line -> if (at in starts) listOf("", line) else listOf(line) }.joinToString("\n"))
    }

    /** `[Ana]: ok` reads as the address of a link named Ana, and is drawn nowhere. One no link opens by is words: its bracket
     * is escaped, so its line reads as written. */
    private fun withLostLines(written: String): String {
        val nodes = all(parser.parse(written))
        val opened = nodes.mapNotNull { (it as? Link)?.destination ?: (it as? Image)?.destination }.toSet()
        fun named(label: String) = label.trim().replace(Regex("\\s+"), " ").lowercase()
        val names by lazy { Regex("""\[([^\[\]]+)](?!:)""").findAll(written).map { named(it.groupValues[1]) }.toSet() }
        val lost = nodes.filterIsInstance<LinkReferenceDefinition>()
            .filterNot { it.destination in opened && named(it.label) in names && linkTo(it.label, it.destination) != null }
            .mapNotNull { it.sourceSpans.firstOrNull() }.associate { it.lineIndex to it.columnIndex }
        if (lost.isEmpty()) return written
        return written.lines().mapIndexed { at, line ->
            val bracket = lost[at]?.let { line.indexOf('[', it) } ?: -1
            if (bracket < 0) line else line.replaceRange(bracket, bracket, "\\")
        }.joinToString("\n")
    }

    private fun all(node: Node): List<Node> = listOf(node) + node.kids.flatMap(::all)

    private val listStart = Regex(" *[0-9]{1,3}[.)] +[^ ]")

    /** The source lines, from 0, that go on a paragraph begun on a line above. */
    private fun continuationLines(node: Node): List<Int> =
        if (node is Paragraph) node.sourceSpans.map { it.lineIndex }.distinct().drop(1) else node.kids.flatMap(::continuationLines)

    private fun block(node: Node): MarkdownBlock? = when (node) {
        is Heading -> MarkdownBlock.Title(node.level, inlines(node.kids))
        is Paragraph -> inlines(node.kids).takeIf { it.isNotEmpty() }?.let(MarkdownBlock::Words)
        is ListBlock -> MarkdownBlock.Items(items(node, isNested = false))
        is FencedCodeBlock -> MarkdownBlock.CodeLines(node.literal.trim('\n'))
        is IndentedCodeBlock -> MarkdownBlock.CodeLines(node.literal.trim('\n'))
        is TableBlock -> {
            val (head, body) = node.kids.partition { it is TableHead }
            fun rows(parts: List<Node>) = parts.flatMap { it.kids }.map { row -> row.kids.map { inlines(it.kids) } }
            MarkdownBlock.Table(rows(head).firstOrNull().orEmpty(), rows(body.filterIsInstance<TableBody>()))
        }
        is ThematicBreak -> MarkdownBlock.Space
        else -> null
    }

    /** A quote's words, its paragraphs one per line; its source when its last line, after its words, is `*…*` alone. */
    private fun quoted(quote: BlockQuote): MarkdownBlock.Quote {
        val nodes = quote.kids
        val last = nodes.lastOrNull()
        // `> *Approved*` alone is the quote, not its source.
        if (nodes.size > 1) last?.let(::sourceLine)?.let { return MarkdownBlock.Quote(lines(nodes.dropLast(1)), it) }
        val parts = (last as? Paragraph)?.kids.orEmpty()
        val source = parts.lastOrNull()
        if (parts.size < 2 || source !is Emphasis || !parts[parts.size - 2].isBreak) return MarkdownBlock.Quote(lines(nodes), null)
        // `> words` then `*source*` on the next line: one paragraph, its last line the source.
        return MarkdownBlock.Quote(joined(nodes.dropLast(1).map(::line) + listOf(inlines(parts.dropLast(2)))), inlines(source.kids))
    }

    /** A paragraph that is one `*…*` and nothing else: a quote's source. */
    private fun sourceLine(node: Node): List<Inline>? = ((node as? Paragraph)?.kids?.singleOrNull() as? Emphasis)?.let { inlines(it.kids) }

    /** Blocks as one run of lines, each read for what it is: a quote or a list inside a list item or a quote is its words
     * formatted, never its Markdown source. */
    private fun lines(nodes: List<Node>): List<Inline> = joined(nodes.map(::line))

    private fun joined(lines: List<List<Inline>>, between: String = "\n") =
        lines.flatMapIndexed { at, line -> if (at > 0) listOf(Inline(between)) + line else line }.merged()

    private fun line(node: Node): List<Inline> = when (node) {
        is Paragraph, is Heading, is TableCell -> inlines(node.kids)
        is BlockQuote -> quoted(node).let { joined(listOfNotNull(it.words, it.source)) }
        is ListBlock -> joined(items(node, isNested = true).map { listOf(Inline("${it.marker} ")) + it.words })
        is FencedCodeBlock -> listOf(Inline(node.literal.trim('\n'), isCode = true))
        is IndentedCodeBlock -> listOf(Inline(node.literal.trim('\n'), isCode = true))
        is TableBlock -> joined(node.kids.flatMap { it.kids }.map { row -> joined(row.kids.map(::line), " · ") })
        else -> lines(node.kids)
    }

    private fun items(list: ListBlock, isNested: Boolean): List<ListEntry> {
        val first = (list as? OrderedList)?.markerStartNumber
        return list.kids.flatMapIndexed { at, item ->
            val box = item.kids.firstNotNullOfOrNull { it as? TaskListItemMarker }?.let { if (it.isChecked) CHECKED else UNCHECKED }
            val (nested, words) = item.kids.filter { it !is TaskListItemMarker }.partition { it is ListBlock }
            val entry = ListEntry(box ?: first?.let { "${it + at}." } ?: "•", lines(words))
            val under = nested.flatMap { items(it as ListBlock, isNested = true) }
            if (isNested) listOf(entry) + under else listOf(entry.copy(items = under))
        }
    }

    /** Runs with neighbours in the same style joined, the addresses written bare among them as links, and no line break at either end. */
    private fun inlines(nodes: List<Node>): List<Inline> {
        val runs = nodes.flatMap { runs(it, Inline("")) }.merged().flatMap { run ->
            val pieces = if (run.link == null) bareLinks(run.text) else emptyList()
            // Code is as written; one that is an address and nothing else still opens.
            if (run.link != null || run.isCode && pieces.size != 1) listOf(run)
            else pieces.map { run.copy(text = it.text, link = it.link, goesTo = it.goesTo) }
        }.toMutableList()
        if (runs.isNotEmpty()) runs[0] = runs[0].let { it.copy(text = it.text.trimStart('\n')) }
        if (runs.isNotEmpty()) runs[runs.lastIndex] = runs.last().let { it.copy(text = it.text.trimEnd('\n')) }
        return runs.filter { it.text.isNotEmpty() }
    }

    private fun List<Inline>.merged() = fold(mutableListOf<Inline>()) { runs, run ->
        val last = runs.lastOrNull()
        if (last != null && last.copy(text = "") == run.copy(text = "")) runs[runs.lastIndex] = last.copy(text = last.text + run.text) else runs += run
        runs
    }

    private fun runs(node: Node, style: Inline): List<Inline> = when (node) {
        // An entity (`&#x202E;`) can write a turning mark the source did not show.
        is Text -> listOf(style.copy(text = node.literal.withoutTurning()))
        is Code -> listOf(style.copy(text = node.literal, isCode = true))
        // A line the agent broke stays broken, as in a chat.
        is SoftLineBreak, is HardLineBreak -> listOf(style.copy(text = "\n"))
        is HtmlInline -> listOf(style.copy(text = if (lineBreak.matches(node.literal)) "\n" else node.literal))
        is Image -> listOf(style.whole(plain(node), node.destination))
        is Link -> plain(node).let { label ->
            if (label.isBlank()) listOf(style.whole(label, node.destination)) else node.kids.flatMap { runs(it, style.linked(label, node.destination)) }
        }
        is StrongEmphasis -> node.kids.flatMap { runs(it, style.copy(isBold = true)) }
        is Emphasis -> node.kids.flatMap { runs(it, style.copy(isItalic = true)) }
        is Strikethrough -> node.kids.flatMap { runs(it, style.copy(isStruck = true)) }
        else -> node.kids.flatMap { runs(it, style) }
    }

    /** A link in one run: its label, or the address of one that has none. */
    private fun Inline.whole(label: String, address: String): Inline =
        label.ifBlank { address.withoutTurning() }.let { linked(it, address).copy(text = it) }

    private fun Inline.linked(label: String, address: String): Inline {
        val to = linkTo(label, address.withoutTurning())
        return copy(link = to?.link, goesTo = to?.goesTo)
    }

    private fun plain(node: Node): String = node.kids.joinToString("") { runs(it, Inline("")).joinToString("") { run -> run.text } }

    private val lineBreak = Regex("<br\\s*/?>", RegexOption.IGNORE_CASE)
    private val Node.isBreak get() = this is SoftLineBreak || this is HardLineBreak
    private val Node.kids: List<Node> get() = generateSequence(firstChild) { it.next }.toList()

    const val CHECKED = "☑"
    const val UNCHECKED = "☐"
    private const val MAX_NESTING = 50
}
