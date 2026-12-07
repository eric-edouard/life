import ContextMarkdown
import LifeConnector
import SwiftUI

// Life's words and its answer blocks, as components: Markdown in the app's type, then a document, a phrase, a place and a table.

/// Markdown as `ContextMarkdown` reads it, drawn in the app's type. Its words are `SelectableText`, a run of text blocks
/// to each view, so a long press selects in place across paragraphs and lists; a quote or code block selects on its own
/// and a table's cells copy whole.
struct MarkdownView: View {
    let text: String
    /// The reading size for this passage, including its lists.
    var paragraph: TypeStep?
    var isAnswer = false
    /// The words' colour (a UIKit view takes no `foregroundStyle`).
    var tone: Color = Palette.fg
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.designCatalog) private var catalog
    private var bodyStep: TypeStep { (isAnswer ? TypeStep.threadBody : (paragraph ?? .body15)).resolved(catalog) }
    private var boldStep: TypeStep { (isAnswer ? TypeStep.threadStrong : (paragraph ?? .bodyBold)).resolved(catalog) }
    private var codeStep: TypeStep { (isAnswer ? TypeStep.answerCode : .codeInline).resolved(catalog) }

    private var inlineFonts: InlineFonts { inlineFonts(body: bodyStep, bold: boldStep) }

    private func inlineFonts(for step: TypeStep) -> InlineFonts {
        let resolved = step.resolved(catalog)
        return inlineFonts(body: resolved, bold: resolved)
    }

    private func inlineFonts(body: TypeStep, bold: TypeStep) -> InlineFonts {
        InlineFonts(
            bold: bold.font(at: size),
            italic: body.font(at: size, italic: true),
            boldItalic: bold.font(at: size, italic: true),
            code: codeStep.font(at: size)
        )
    }

    private func faces(_ body: TypeStep, bold: TypeStep? = nil) -> InlineFaces {
        let (body, bold) = (body.resolved(catalog), (bold ?? body).resolved(catalog))
        return InlineFaces(
            body: body.uiFont(at: size), bold: bold.uiFont(at: size), italic: body.uiFont(at: size, italic: true),
            boldItalic: bold.uiFont(at: size, italic: true), code: codeStep.uiFont(at: size), color: UIColor(tone))
    }

    private var lineSpacing: CGFloat {
        isAnswer ? catalog.number("answer.body.lineSpacing") : (paragraph ?? .body15).lineSpacing ?? 0
    }

    /// The blocks in runs: text blocks together, each quote, code block and table alone; each with its space before.
    private enum Run {
        case words([(ContextBlock, CGFloat)])
        case alone(ContextBlock, CGFloat)
    }

    private func runs(_ blocks: [ContextBlock]) -> [Run] {
        var runs: [Run] = []
        var extra: CGFloat = 0
        for (i, block) in blocks.enumerated() {
            let gap = (i == 0 ? 0 : spacing(from: blocks[i - 1], to: block)) + extra
            extra = 0
            switch block {
            case .space: extra = Metrics.Spacing.s
            case .code, .table, .quote: runs.append(.alone(block, gap))
            default:
                if case .words(let words)? = runs.last {
                    runs[runs.count - 1] = .words(words + [(block, gap)])
                } else {
                    runs.append(.words([(block, gap)]))
                }
            }
        }
        return runs
    }

    var body: some View {
        let runs = runs(ContextMarkdown.blocks(text))
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(runs.enumerated()), id: \.offset) { _, run in
                switch run {
                case .words(let blocks):
                    SelectableText(text: words(blocks)).padding(.top, blocks.first?.1 ?? 0)
                case .alone(let block, let gap): alone(block).padding(.top, gap)
                }
            }
        }
    }

    private func spacing(from previous: ContextBlock, to block: ContextBlock) -> CGFloat {
        guard isAnswer else { return Metrics.Spacing.s }
        if case .heading = block { return catalog.number("answer.headingBefore") }
        if case .heading = previous { return catalog.number("answer.headingAfter") }
        return catalog.number("answer.paragraphGap")
    }

    /// One run of text blocks as one string: each block's paragraphs, its first spaced from the block before.
    private func words(_ blocks: [(ContextBlock, CGFloat)]) -> NSAttributedString {
        let out = NSMutableAttributedString()
        for (i, (block, gap)) in blocks.enumerated() {
            let piece = paragraphs(of: block)
            guard piece.length > 0 else { continue }
            if out.length > 0 { out.append(NSAttributedString(string: "\n")) }
            if i > 0 { piece.spaceBefore(gap) }
            out.append(piece)
        }
        return out
    }

    private func paragraphs(of block: ContextBlock) -> NSMutableAttributedString {
        let body = faces(isAnswer ? .threadBody : (paragraph ?? .body15), bold: boldStep)
        switch block {
        case .heading(let level, let runs):
            let step: TypeStep =
                isAnswer
                ? (level == 1 ? .greeting : level == 2 ? .threadHeading2 : .threadHeading3)
                : (level <= 2 ? .rowTitle : .header)
            let heading = runs.styled(faces(step)).styled(lineSpacing: lineSpacing)
            // VoiceOver's headings rotor finds it, as a heading `Text` was.
            heading.addAttribute(
                .accessibilityTextHeadingLevel, value: level, range: NSRange(location: 0, length: heading.length))
            return heading
        case .paragraph(let runs):
            return runs.styled(body).styled(lineSpacing: lineSpacing)
        case .list(let items):
            return list(items, faces: body, indent: 0)
        case .quote(let runs, _):
            // Its source is its own row under it (`QuoteSourceRow`).
            return runs.styled(body).styled(lineSpacing: lineSpacing)
        case .code, .table, .space: return NSMutableAttributedString()
        }
    }

    private func list(_ items: [ContextListItem], faces: InlineFaces, indent: CGFloat) -> NSMutableAttributedString {
        let gap = isAnswer ? catalog.number("answer.listItemGap") : Metrics.Spacing.xs
        let markerGap = isAnswer ? catalog.number("answer.listMarkerGap") : Metrics.Spacing.s
        let out = NSMutableAttributedString()
        for (i, item) in items.enumerated() {
            let markerWidth = (item.marker as NSString).size(withAttributes: [.font: faces.body]).width
            let line = NSMutableAttributedString(
                string: item.marker + "\t", attributes: [.font: faces.body, .foregroundColor: UIColor(Palette.muted)])
            line.append(item.text.styled(faces))
            let hang = indent + markerWidth + markerGap
            line.styled(lineSpacing: lineSpacing, indent: hang, firstLine: indent, before: i == 0 ? 0 : gap)
            if out.length > 0 { out.append(NSAttributedString(string: "\n")) }
            out.append(line)
            if !item.items.isEmpty {
                let nested = list(item.items, faces: faces, indent: hang)
                nested.spaceBefore(gap)
                out.append(NSAttributedString(string: "\n"))
                out.append(nested)
            }
        }
        return out
    }

    @ViewBuilder private func alone(_ block: ContextBlock) -> some View {
        switch block {
        case .code(let code):
            SelectableText(
                text: NSAttributedString(
                    string: code,
                    attributes: [
                        .font: (isAnswer ? TypeStep.answerCode : .monoDetail).resolved(catalog).uiFont(at: size),
                        .foregroundColor: UIColor(tone),
                    ])
            )
            .padding(Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.control))
        case .table(let head, let rows):
            Grid(alignment: .leading, horizontalSpacing: Metrics.Spacing.l, verticalSpacing: Metrics.Spacing.xs) {
                GridRow {
                    ForEach(Array(head.enumerated()), id: \.offset) { _, c in
                        let headStep: TypeStep = isAnswer ? .threadStrong : .heading
                        Text(c.attributed(fonts: inlineFonts(for: headStep))).font(headStep)
                    }
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, c in
                            Text(c.attributed(fonts: inlineFonts))
                        }
                    }
                }
            }
            .font(bodyStep)
            .foregroundStyle(tone)
            .textSelection(.enabled)
        case .quote(_, let source):
            // A quote stands apart from Life's words: a quiet bar at its left, as on a matter's evidence; where it came
            // from under it, opening the message when Life links it.
            VStack(alignment: .leading, spacing: 0) {
                SelectableText(text: paragraphs(of: block))
                    .padding(.leading, 2 + Metrics.Spacing.m)
                    .overlay(alignment: .leading) {
                        Capsule().fill(Palette.muted).frame(width: 2).accessibilityHidden(true)
                    }
                if let source { QuoteSourceRow(source: QuoteSource(source), step: isAnswer ? .threadCaption : .line) }
            }
        default: EmptyView()
        }
    }
}

/// Where a quote came from, under its bar: the channel's icon, who, where and when ("Relay Co, Mail, 7 Dec"), and a
/// the `open` mark when it opens the message (his ask of 7 Dec 2026).
struct QuoteSourceRow: View {
    let source: QuoteSource
    let step: TypeStep
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let link = source.link {
            Button {
                if let url = link.opening(name: source.words) { openURL(url) }
            } label: {
                row(isOpening: true)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens the message")
        } else {
            row(isOpening: false)
        }
    }

    private static func mark(_ channel: QuoteSource.Channel) -> Glyph.Mark {
        switch channel {
        case .mail: .mail
        case .heard: .wave
        case .chat: .bubble
        }
    }

    private func row(isOpening: Bool) -> some View {
        HStack(spacing: Metrics.Spacing.xs + 2) {
            if let channel = source.channel { Glyph(Self.mark(channel), size: 13) }
            Text(source.words).lineLimit(2)
            if isOpening { Glyph(.open, size: 13) }
        }
        .font(step)
        .foregroundStyle(Palette.muted)
        .padding(.leading, 2 + Metrics.Spacing.m)
        // A tappable one is a whole tap target tall; a plain one sits just under the quote.
        .frame(minHeight: isOpening ? Metrics.tapTarget : nil, alignment: .leading)
        .padding(.top, isOpening ? 0 : Metrics.Spacing.xs)
        .contentShape(.rect)
    }
}

/// The UIKit faces of one passage's inline runs, and its colour.
struct InlineFaces {
    var body: UIFont
    var bold: UIFont
    var italic: UIFont
    var boldItalic: UIFont
    var code: UIFont
    var color: UIColor
}

extension NSMutableAttributedString {
    /// Sets one paragraph style over the whole string (keeping any the runs set): line spacing, the hanging indent of
    /// a list item or quote, and the space before its first line.
    @discardableResult
    func styled(lineSpacing: CGFloat, indent: CGFloat = 0, firstLine: CGFloat? = nil, before: CGFloat = 0) -> Self {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = lineSpacing
        style.headIndent = indent
        style.firstLineHeadIndent = firstLine ?? indent
        style.paragraphSpacingBefore = before
        if firstLine != nil { style.tabStops = [NSTextTab(textAlignment: .natural, location: indent)] }
        addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: length))
        return self
    }

    /// Adds `gap` before the string's first paragraph.
    func spaceBefore(_ gap: CGFloat) {
        guard length > 0 else { return }
        let range = (string as NSString).paragraphRange(for: NSRange(location: 0, length: 0))
        let style =
            (attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.mutableCopy()
            as? NSMutableParagraphStyle ?? NSMutableParagraphStyle()
        style.paragraphSpacingBefore += gap
        addAttribute(.paragraphStyle, value: style, range: range)
    }
}

extension URL {
    /// A `life:` ref as a link `RootView` opens (`life-open:`), the one way to open a profile, an ask or a page; `name`,
    /// the words it was written under (a profile turn's words), after `#`.
    static func lifeOpen(_ ref: String, name: String? = nil) -> URL? {
        let encoded = { (s: String) in s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? s }
        return URL(string: "life-open:" + encoded(ref) + (name.map { "#" + encoded($0) } ?? ""))
    }

    /// The `life:` ref a `lifeOpen` link names; nil for any other link.
    static func lifeRef(_ url: URL) -> String? {
        guard url.scheme == "life-open" else { return nil }
        return url.absoluteString.dropFirst("life-open:".count).prefix { $0 != "#" }.removingPercentEncoding
    }

    /// The name a `lifeOpen` link was written under.
    static func lifeName(_ url: URL) -> String? { url.fragment?.removingPercentEncoding }
}

extension ContextLink {
    /// The URL a tap on this link opens: a web or system one as it is, one of Life's things as `life-open:` (`name`,
    /// the words it was written under), the one scheme `RootView` and `AnswerView` read.
    func opening(name: String) -> URL? {
        switch self {
        case .web(let url), .system(let url): url
        case .life(let ref, _): .lifeOpen(ref, name: name)
        }
    }
}

/// Fonts for inline Markdown runs where Manrope's variable face ignores SwiftUI's presentation intents alone.
struct InlineFonts {
    var bold: Font?
    var italic: Font?
    var boldItalic: Font?
    var code: Font?
}

extension [Inline] {
    /// The runs as one UIKit string in `faces`: what `SelectableText` draws. A web or system link opens; a `life:` name is
    /// bold and opens (`life-open:`).
    func styled(_ faces: InlineFaces) -> NSMutableAttributedString {
        reduce(into: NSMutableAttributedString()) { text, run in
            var attributes: [NSAttributedString.Key: Any] = [.foregroundColor: faces.color]
            let isBold = run.isBold || { if case .life = run.link { true } else { false } }()
            attributes[.font] =
                run.isCode
                ? faces.code
                : isBold && run.isItalic
                    ? faces.boldItalic : isBold ? faces.bold : run.isItalic ? faces.italic : faces.body
            if run.isStrikethrough { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            switch run.link {
            case .web, .system:
                attributes[.link] = run.link?.opening(name: run.text)
                attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            case .life:
                attributes[.link] = run.link?.opening(name: run.text)
                attributes[.foregroundColor] = UIColor(Palette.ai)
                attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            case nil: break
            }
            text.append(NSAttributedString(string: run.text, attributes: attributes))
        }
    }

    /// The runs as one styled text, for a table's cells. A web or system link opens; a `life:` name is bold and opens
    /// (`life-open:`): `AnswerView` unfolds it, else `RootView` opens it.
    func attributed(fonts: InlineFonts) -> AttributedString {
        reduce(into: AttributedString()) { text, run in
            var piece = AttributedString(run.text)
            if run.isBold { piece.inlinePresentationIntent = .stronglyEmphasized }
            if run.isItalic {
                piece.inlinePresentationIntent = (piece.inlinePresentationIntent ?? []).union(.emphasized)
            }
            if run.isStrikethrough { piece.strikethroughStyle = .single }
            if run.isCode {
                piece.inlinePresentationIntent = .code
                if let code = fonts.code { piece.font = code }
            } else if run.isBold && run.isItalic {
                if let boldItalic = fonts.boldItalic { piece.font = boldItalic }
            } else if run.isBold {
                if let bold = fonts.bold { piece.font = bold }
            } else if run.isItalic {
                if let italic = fonts.italic { piece.font = italic }
            }
            switch run.link {
            case .web, .system:
                piece.link = run.link?.opening(name: run.text)
                piece.underlineStyle = .single
            case .life:
                piece.inlinePresentationIntent = .stronglyEmphasized
                if let bold = fonts.bold { piece.font = bold }
                piece.underlineStyle = .single
                piece.foregroundColor = Palette.ai
                piece.link = run.link?.opening(name: run.text)
            case nil: break
            }
            text += piece
        }
    }
}
