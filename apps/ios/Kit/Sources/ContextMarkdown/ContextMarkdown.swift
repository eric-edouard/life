import Foundation
import Markdown

/// Where a link in a context goes: one of Life's things (`life:` and exactly the ref `fetch` opens), a web page, or
/// anything else, which the system opens (`tel:`, `mailto:`, Maps, the app's own `life://` deep links). The one reader of a link's destination.
public enum ContextLink: Equatable, Sendable {
    /// `ref` percent-decoded, as the card's `lifeLinks` name it; `words` the link's own text.
    case life(ref: String, words: String)
    case web(URL)
    case system(URL)

    private static let lifeScheme = "life:"

    /// The schemes the system opens (decision 81: a call, a mail, Maps); any other is never opened.
    private static let systemSchemes: Set<String> = ["tel", "mailto", "maps"]

    /// A Markdown link's destination; nil for one that is none of these (no scheme, or another app's), which shows as
    /// its words and opens nothing.
    public init?(destination: String, words: String = "") {
        // `life://open?…` is the app's own deep link, never a ref: the system hands it back to the app.
        if destination.hasPrefix("life://"), let url = URL(string: destination) {
            self = .system(url)
            return
        }
        if destination.hasPrefix(Self.lifeScheme) {
            let ref = String(destination.dropFirst(Self.lifeScheme.count))
            self = .life(ref: ref.removingPercentEncoding ?? ref, words: words)
            return
        }
        guard let url = URL(string: destination), let scheme = url.scheme?.lowercased() else { return nil }
        let isWeb = scheme == "http" || scheme == "https"
        if Self.systemSchemes.contains(scheme) || (isWeb && url.host()?.lowercased() == "maps.apple.com") {
            self = .system(url)
        } else if isWeb {
            self = .web(url)
        } else {
            return nil
        }
    }
}

/// A run of text in one style.
public struct Inline: Equatable, Sendable {
    public var text: String
    public var isBold = false
    public var isItalic = false
    public var isStrikethrough = false
    public var isCode = false
    public var link: ContextLink?

    public init(
        _ text: String, isBold: Bool = false, isItalic: Bool = false, isStrikethrough: Bool = false,
        isCode: Bool = false, link: ContextLink? = nil
    ) {
        (self.text, self.isBold, self.isItalic, self.isStrikethrough, self.isCode, self.link) = (
            text, isBold, isItalic, isStrikethrough, isCode, link
        )
    }
}

/// An item of a list: its marker (`•`, `3.`, or a box, `☐` or `☑`), its words, and its own items, one level deep (deeper ones follow flat).
public struct ContextListItem: Equatable, Sendable {
    public let marker: String
    public let text: [Inline]
    public let items: [ContextListItem]
}

/// A block of a context as the sheet draws it (the spec's table, KitContext).
public enum ContextBlock: Equatable, Sendable {
    /// The heading depth from the Markdown source.
    case heading(level: Int, [Inline])
    case paragraph([Inline])
    case list([ContextListItem])
    /// A message someone wrote, and the `*…*` line after it that says whose and where.
    case quote([Inline], source: [Inline]?)
    case code(String)
    case table(head: [[Inline]], rows: [[[Inline]]])
    /// `---`: a space, no line.
    case space
}

/// A card's context, read by Apple's swift-markdown into the blocks the sheet draws. Images and raw HTML are not
/// rendered: an image shows as a link to it, HTML as its text (`<br>` breaks the line). A link inside code stays literal.
public enum ContextMarkdown {
    public static func blocks(_ markdown: String) -> [ContextBlock] {
        let children = Array(document(markdown).children)
        var blocks: [ContextBlock] = []
        var index = 0
        while index < children.count {
            let child = children[index]
            index += 1
            if let quote = child as? BlockQuote {
                var (text, source) = quoted(quote)
                // `> words` then a blank line then `*source*`: the source is the paragraph after the quote.
                if source == nil, index < children.count, let line = sourceLine(children[index]) {
                    source = line
                    index += 1
                }
                blocks.append(.quote(text, source: source))
            } else {
                blocks.append(contentsOf: block(child))
            }
        }
        return blocks
    }

    /// Markdown starts a list right under a line of words only when it starts at 1, so `**Later**` then `4. Call` reads as
    /// one paragraph. The blank line such a list needs is added, and the text read again.
    private static func document(_ markdown: String) -> Document {
        let written = withLostLines(markdown)
        // The agent's words as written: no smart quotes or dashes.
        let read = Document(parsing: written, options: .disableSmartOpts)
        var lines = written.split(omittingEmptySubsequences: false) { ["\n", "\r\n", "\r"].contains($0) }
        let starts = continuationLines(read).filter {
            lines.indices.contains($0 - 1) && lines[$0 - 1].prefixMatch(of: #/ *[0-9]{1,3}[.)] +[^ ]/#) != nil
        }
        guard !starts.isEmpty else { return read }
        for line in starts.sorted(by: >) { lines.insert("", at: line - 1) }
        return Document(parsing: lines.joined(separator: "\n"), options: .disableSmartOpts)
    }

    /// `[Ana]: ok` reads as the address of a link named Ana, and is drawn nowhere. One no link opens by is words: its
    /// bracket is escaped, so its line reads as written.
    private static func withLostLines(_ markdown: String) -> String {
        let read = Document(parsing: markdown, options: .disableSmartOpts)
        let covered = coveredLeafLines(read)
        var lines = markdown.split(omittingEmptySubsequences: false) { ["\n", "\r\n", "\r"].contains($0) }
            .map(String.init)
        var opened: Set<String>?
        var names: Set<String>?
        var changed = false
        for index in lines.indices where !covered.contains(index + 1) {
            let line = lines[index]
            guard
                let match = line.prefixMatch(
                    of:
                        #/^(?:[ \t]*>[ \t]?|[ \t]*(?:[-+*]|[0-9]{1,9}[.)])[ \t]+)*[ ]{0,3}(\[)([^\[\]\n]+)\]:[ \t]*(?:<([^>\n]*)>|(\S+))/#
                )
            else { continue }
            let label = normalizedLabel(String(match.2))
            let destination = String(match.3 ?? match.4 ?? "")
            let usedDestinations =
                opened
                ?? {
                    let found = usedLinkDestinations(read)
                    opened = found
                    return found
                }()
            let usedNames =
                names
                ?? {
                    let found = referenceNames(in: markdown)
                    names = found
                    return found
                }()
            if !destination.isEmpty, usedDestinations.contains(destination), usedNames.contains(label),
                ContextLink(destination: destination) != nil
            {
                continue
            }
            lines[index].insert("\\", at: match.1.startIndex)
            changed = true
        }
        return changed ? lines.joined(separator: "\n") : markdown
    }

    /// Source lines (from 1) covered by a leaf block, so link-reference definitions swallowed outside them stand out.
    private static func coveredLeafLines(_ markup: any Markup) -> Set<Int> {
        var lines: Set<Int> = []
        func walk(_ node: any Markup) {
            switch node {
            case is Paragraph, is Heading, is CodeBlock, is HTMLBlock, is Table, is ThematicBreak:
                if let range = node.range {
                    for line in range.lowerBound.line...range.upperBound.line { lines.insert(line) }
                }
            default:
                for child in node.children { walk(child) }
            }
        }
        walk(markup)
        return lines
    }

    private static func usedLinkDestinations(_ markup: any Markup) -> Set<String> {
        var found: Set<String> = []
        func walk(_ node: any Markup) {
            if let link = node as? Link, let destination = link.destination { found.insert(destination) }
            if let image = node as? Image, let source = image.source { found.insert(source) }
            for child in node.children { walk(child) }
        }
        walk(markup)
        return found
    }

    private static func normalizedLabel(_ label: String) -> String {
        label.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }

    private static func referenceNames(in markdown: String) -> Set<String> {
        Set(markdown.matches(of: #/\[([^\[\]]+)\](?!:)/#).map { normalizedLabel(String($0.1)) })
    }

    /// The source lines, from 1, that go on a paragraph begun on a line above.
    private static func continuationLines(_ markup: any Markup) -> [Int] {
        guard let paragraph = markup as? Paragraph else { return markup.children.flatMap(continuationLines) }
        guard let range = paragraph.range, range.lowerBound.line < range.upperBound.line else { return [] }
        return Array((range.lowerBound.line + 1)...range.upperBound.line)
    }

    /// The words as he reads them, without Markdown's marks, each web link's address after its words: what Copy puts on
    /// the pasteboard.
    public static func plainText(_ markdown: String) -> String {
        func words(_ runs: [Inline]) -> String {
            runs.indices.map { index in
                let run = runs[index]
                guard case .web(let url) = run.link,
                    !["", "https://", "http://"].contains(where: { $0 + run.text == url.absoluteString }),
                    index == runs.count - 1 || runs[index + 1].link != run.link
                else { return run.text }
                return "\(run.text) (\(url.absoluteString))"
            }.joined()
        }
        func lines(_ items: [ContextListItem], indent: String = "") -> [String] {
            items.flatMap { ["\(indent)\($0.marker) \(words($0.text))"] + lines($0.items, indent: indent + "  ") }
        }
        return blocks(markdown).compactMap { block -> String? in
            switch block {
            case .heading(_, let runs), .paragraph(let runs): words(runs)
            case .list(let items): lines(items).joined(separator: "\n")
            case .quote(let runs, let source): ([runs] + [source].compactMap(\.self)).map(words).joined(separator: "\n")
            case .code(let code): code
            case .table(let head, let rows):
                ([head] + rows).map { $0.map(words).joined(separator: "\t") }.joined(separator: "\n")
            case .space: nil
            }
        }.joined(separator: "\n\n")
    }

    private static func block(_ markup: any Markup) -> [ContextBlock] {
        switch markup {
        case let heading as Heading: [.heading(level: heading.level, inlines(heading))]
        case let paragraph as Paragraph: [.paragraph(inlines(paragraph))]
        case let list as any ListItemContainer: [.list(items(list, isNested: false))]
        case let code as CodeBlock: [.code(codeText(code))]
        case let html as HTMLBlock: [.paragraph(line(html))]
        case let table as Table:
            [
                .table(
                    head: table.head.cells.map(inlines),
                    rows: table.body.rows.map { $0.cells.map(inlines) })
            ]
        case is ThematicBreak: [.space]
        default: []
        }
    }

    private static func codeText(_ code: CodeBlock) -> String { code.code.trimmingCharacters(in: .newlines) }

    /// A quote's words, its paragraphs one per line; its source when its last line, after its words, is `*…*` alone.
    private static func quoted(_ quote: BlockQuote) -> (text: [Inline], source: [Inline]?) {
        var paragraphs = Array(quote.children)
        var source: [Inline]?
        // Its own last line is its source only after quoted words: `> *Approved*` alone is the quote.
        if paragraphs.count > 1, let last = paragraphs.last, let line = sourceLine(last) {
            source = line
            paragraphs.removeLast()
        } else if let last = paragraphs.last as? Paragraph {
            // `> words` then `*source*` on the next line: one paragraph, its last line the source.
            let parts = Array(last.inlineChildren)
            if parts.count >= 2, parts[parts.count - 2] is SoftBreak || parts[parts.count - 2] is LineBreak,
                let emphasis = parts.last as? Emphasis
            {
                source = inlines(emphasis)
                paragraphs[paragraphs.count - 1] = Paragraph(parts.dropLast(2))
            }
        }
        return (lines(paragraphs), source)
    }

    /// Blocks as one run of lines, each read for what it is: a quote or a list inside a list item or a quote is its
    /// words formatted, never its Markdown source.
    private static func lines(_ blocks: [any Markup]) -> [Inline] {
        blocks.enumerated().flatMap { index, block in
            (index > 0 ? [Inline("\n")] : []) + line(block)
        }
    }

    private static func line(_ block: any Markup) -> [Inline] {
        switch block {
        case let container as any InlineContainer: return inlines(container)
        case let quote as BlockQuote:
            let (text, source) = quoted(quote)
            return text + (source.map { [Inline("\n")] + $0 } ?? [])
        case let list as any ListItemContainer:
            return items(list, isNested: true).enumerated().flatMap { index, item in
                (index > 0 ? [Inline("\n")] : []) + [Inline(item.marker + " ")] + item.text
            }
        case let code as CodeBlock: return [Inline(codeText(code), isCode: true)]
        case let html as HTMLBlock: return [Inline(html.rawHTML.trimmingCharacters(in: .whitespacesAndNewlines))]
        case let table as Table:
            // A table's rows as lines, its cells joined by " · ".
            let rows = [Array(table.head.cells)] + table.body.rows.map { Array($0.cells) }
            return rows.enumerated().flatMap { index, cells in
                (index > 0 ? [Inline("\n")] : [])
                    + cells.enumerated().flatMap { at, cell in (at > 0 ? [Inline(" · ")] : []) + inlines(cell) }
            }
        // A break or any block still unknown: its children's words, never its source.
        default: return lines(Array(block.children))
        }
    }

    /// A paragraph that is one `*…*` and nothing else: a quote's source.
    private static func sourceLine(_ markup: any Markup) -> [Inline]? {
        guard let paragraph = markup as? Paragraph, paragraph.childCount == 1,
            let emphasis = paragraph.child(at: 0) as? Emphasis
        else { return nil }
        return inlines(emphasis)
    }

    private static func items(_ list: any ListItemContainer, isNested: Bool) -> [ContextListItem] {
        var number = (list as? OrderedList).map { Int($0.startIndex) }
        var found: [ContextListItem] = []
        for item in list.listItems {
            let box = item.checkbox.map { $0 == .checked ? "☑" : "☐" }
            let marker = box ?? number.map { "\($0)." } ?? "•"
            number = number.map { $0 + 1 }
            let words = lines(item.children.filter { !($0 is any ListItemContainer) })
            let nested = item.children.compactMap { $0 as? any ListItemContainer }.flatMap { items($0, isNested: true) }
            if isNested {
                found.append(ContextListItem(marker: marker, text: words, items: []))
                found.append(contentsOf: nested)
            } else {
                found.append(ContextListItem(marker: marker, text: words, items: nested))
            }
        }
        return found
    }

    private struct Style {
        var isBold = false
        var isItalic = false
        var isStrikethrough = false
        var link: ContextLink?
        var isLinkLabel = false
    }

    /// A container's runs, neighbours in the same style joined (the parser splits words at punctuation and tags).
    private static func inlines(_ container: any Markup) -> [Inline] {
        inlines(container, Style()).reduce(into: []) { runs, run in
            if var last = runs.last, last.isBold == run.isBold, last.isItalic == run.isItalic,
                last.isStrikethrough == run.isStrikethrough, last.isCode == run.isCode, last.link == run.link
            {
                last.text += run.text
                runs[runs.count - 1] = last
            } else {
                runs.append(run)
            }
        }
    }

    private static func inlines(_ container: any Markup, _ style: Style) -> [Inline] {
        container.children.flatMap { child -> [Inline] in
            var inner = style
            switch child {
            case let text as Markdown.Text: return textRuns(text.string, style)
            case let inline as InlineCode:
                var code = run(inline.code, style)
                code.isCode = true
                return [code]
            // A line the agent broke stays broken, as in a chat.
            case is SoftBreak, is LineBreak: return [run("\n", style)]
            case let html as InlineHTML:
                let isBreak = html.rawHTML.wholeMatch(of: #/<br\s*/?>/#.ignoresCase()) != nil
                return [run(isBreak ? "\n" : html.rawHTML, style)]
            case let image as Image:
                inner.link = image.source.flatMap { ContextLink(destination: $0) }
                return [run(image.plainText.isEmpty ? image.source ?? "" : image.plainText, inner)]
            case let link as Link:
                let destination = link.destination
                if link.plainText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    guard let destination, !destination.isEmpty else { return [] }
                    inner.link = ContextLink(destination: destination, words: destination)
                    return [run(destination, inner)]
                }
                inner.isLinkLabel = true
                inner.link = destination.flatMap { ContextLink(destination: $0, words: link.plainText) }
            case is Strong: inner.isBold = true
            case is Emphasis: inner.isItalic = true
            case is Strikethrough: inner.isStrikethrough = true
            default: break
            }
            return inlines(child, inner)
        }
    }

    private static let linkDetector: NSDataDetector? = {
        do {
            return try NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        } catch {
            return nil
        }
    }()

    /// Detect only written web addresses. Leave code and explicit link labels to the Markdown parser.
    private static func textRuns(_ text: String, _ style: Style) -> [Inline] {
        guard !style.isLinkLabel, text.contains("://"), let linkDetector else { return [run(text, style)] }
        var runs: [Inline] = []
        var start = text.startIndex
        for match in linkDetector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text),
                text[range].prefixMatch(of: #/https?:///#.ignoresCase()) != nil,
                let link = ContextLink(destination: String(text[range]))
            else { continue }
            if start < range.lowerBound { runs.append(run(String(text[start..<range.lowerBound]), style)) }
            var linked = style
            linked.link = link
            runs.append(run(String(text[range]), linked))
            start = range.upperBound
        }
        if start < text.endIndex { runs.append(run(String(text[start...]), style)) }
        return runs
    }

    private static func run(_ text: String, _ style: Style) -> Inline {
        Inline(
            text, isBold: style.isBold, isItalic: style.isItalic, isStrikethrough: style.isStrikethrough,
            link: style.link)
    }
}

/// Where a quote came from, as the line under it shows it: its words ("Relay Co, Mail, 7 Dec"), the message it opens
/// (a `life:` link in them), and its channel, from the message's source, else the channel its words name.
public struct QuoteSource: Equatable, Sendable {
    public let words: String
    public let link: ContextLink?
    /// Nil when neither names a channel ("7 Dec" alone).
    public let channel: NetworkName?

    public enum NetworkName: Sendable { case mail, heard, chat }

    private static let mails: Set<String> = ["mail", "gmail", "email"]
    private static let heard: Set<String> = ["voice", "pendant", "episode", "heard"]
    private static let chats: Set<String> = [
        "chat", "whatsapp", "line", "linkedin", "imessage", "messages", "telegram", "signal", "messenger", "instagram",
        "sms",
    ]

    public init(_ source: [Inline]) {
        words = source.map(\.text).joined().trimmingCharacters(in: .whitespacesAndNewlines)
        link = source.lazy.compactMap(\.link).first
        let ref: String? = if case .life(let ref, _)? = link { ref } else { nil }
        // `msg:<source>|<id>` names its source; a unit's or a line's only its words do.
        let named =
            ref.flatMap { $0.hasPrefix("msg:") ? $0.dropFirst(4).split(separator: "|").first.map(String.init) : nil }
            ?? words
        let tokens = Set(named.lowercased().split { !$0.isLetter }.map(String.init))
        channel =
            if !tokens.isDisjoint(with: Self.mails) {
                .mail
            } else if !tokens.isDisjoint(with: Self.heard) {
                .heard
            } else if ref?.hasPrefix("msg:") == true || !tokens.isDisjoint(with: Self.chats) {
                .chat
            } else {
                nil
            }
    }
}
