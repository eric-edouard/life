import ContextMarkdown
import LifeConnector
import SwiftUI

// Life's words and its answer blocks, as components: Markdown in the app's type, then a document, a phrase, a place and a table.

/// Markdown as `ContextMarkdown` reads it, drawn in the app's type.
struct MarkdownView: View {
    let text: String
    /// The reading size for this passage, including its lists.
    var paragraph: TypeStep?
    @Environment(\.dynamicTypeSize) private var size
    var isAnswer = false
    @Environment(\.designCatalog) private var catalog
    private var bodyStep: TypeStep { (isAnswer ? TypeStep.threadBody : (paragraph ?? .body15)).resolved(catalog) }
    private var boldStep: TypeStep { (isAnswer ? TypeStep.threadStrong : (paragraph ?? .bodyBold)).resolved(catalog) }
    private var codeStep: TypeStep { (isAnswer ? TypeStep.answerCode : .codeInline).resolved(catalog) }

    private var inlineFonts: InlineFonts {
        InlineFonts(
            bold: boldStep.font(at: size),
            italic: bodyStep.font(at: size, italic: true),
            boldItalic: boldStep.font(at: size, italic: true),
            code: codeStep.font(at: size)
        )
    }

    private func inlineFonts(for step: TypeStep) -> InlineFonts {
        let resolved = step.resolved(catalog)
        return InlineFonts(
            bold: resolved.font(at: size),
            italic: resolved.font(at: size, italic: true),
            boldItalic: resolved.font(at: size, italic: true),
            code: codeStep.font(at: size)
        )
    }

    var body: some View {
        let blocks = ContextMarkdown.blocks(text)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { i, block in
                draw(block).padding(.top, i == 0 ? 0 : spacing(from: blocks[i - 1], to: block))
            }
        }
        .transformEnvironment(\.font) { if isAnswer { $0 = TypeStep.threadBody.resolved(catalog).font(at: size) } }
        .transformEnvironment(\.lineSpacing) { if isAnswer { $0 = catalog.number("answer.body.lineSpacing") } }
    }

    private func spacing(from previous: ContextBlock, to block: ContextBlock) -> CGFloat {
        guard isAnswer else { return Metrics.Spacing.s }
        if case .heading = block { return catalog.number("answer.headingBefore") }
        if case .heading = previous { return catalog.number("answer.headingAfter") }
        return catalog.number("answer.paragraphGap")
    }

    @ViewBuilder private func draw(_ block: ContextBlock) -> some View {
        switch block {
        case .heading(let level, let runs):
            let step: TypeStep =
                isAnswer
                ? (level == 1 ? .greeting : level == 2 ? .threadHeading2 : .threadHeading3)
                : (level <= 2 ? .rowTitle : .header)
            Text(runs.attributed(fonts: inlineFonts(for: step))).font(step).accessibilityAddTraits(.isHeader)
        case .paragraph(let runs):
            let text = Text(runs.attributed(fonts: inlineFonts))
            if isAnswer { text.font(.threadBody) } else if let paragraph { text.font(paragraph) } else { text }
        case .list(let items):
            ListView(
                items: items, spacing: isAnswer ? catalog.number("answer.listItemGap") : Metrics.Spacing.xs,
                fonts: inlineFonts,
                markerGap: isAnswer ? catalog.number("answer.listMarkerGap") : Metrics.Spacing.s)
        case .quote(let runs, let source):
            VStack(alignment: .leading, spacing: 2) {
                Text(runs.attributed(fonts: inlineFonts))
                if let source {
                    let sourceStep: TypeStep = isAnswer ? .threadCaption : .line
                    Text(source.attributed(fonts: inlineFonts(for: sourceStep)))
                        .font(sourceStep.resolved(catalog).font(at: size, italic: true))
                        .foregroundStyle(Palette.muted)
                }
            }
            .padding(.leading, Metrics.Spacing.m).overlay(alignment: .leading) {
                Rectangle().fill(Palette.glass).frame(width: 2)
            }
        case .code(let code):
            Text(code).font(isAnswer ? .answerCode : .monoDetail).padding(Metrics.Spacing.m).frame(
                maxWidth: .infinity, alignment: .leading
            )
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
        case .space: Color.clear.frame(height: Metrics.Spacing.s)
        }
    }
}

private struct ListView: View {
    let items: [ContextListItem]
    let spacing: CGFloat
    let fonts: InlineFonts
    let markerGap: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: markerGap) {
                    Text(item.marker).foregroundStyle(Palette.muted)
                    VStack(alignment: .leading, spacing: spacing) {
                        Text(item.text.attributed(fonts: fonts)).fixedSize(horizontal: false, vertical: true)
                        if !item.items.isEmpty {
                            ListView(items: item.items, spacing: spacing, fonts: fonts, markerGap: markerGap)
                        }
                    }
                }
            }
        }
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

/// Fonts for inline Markdown runs where Manrope's variable face ignores SwiftUI's presentation intents alone.
struct InlineFonts {
    var bold: Font?
    var italic: Font?
    var boldItalic: Font?
    var code: Font?
}

extension [Inline] {
    /// The runs as one styled text. A web or system link opens; a `life:` name is bold and opens (`life-open:`): `AnswerView` unfolds it, else `RootView` opens it.
    var attributed: AttributedString { attributed(fonts: InlineFonts()) }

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
            case .web(let url), .system(let url):
                piece.link = url
                piece.underlineStyle = .single
            case .life(let ref, _):
                piece.inlinePresentationIntent = .stronglyEmphasized
                if let bold = fonts.bold { piece.font = bold }
                piece.link = .lifeOpen(ref, name: run.text)
            case nil: break
            }
            text += piece
        }
    }
}
