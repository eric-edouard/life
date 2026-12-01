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
    private var isAnswer: Bool { paragraph == .threadBody }

    var body: some View {
        let blocks = ContextMarkdown.blocks(text)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { i, block in
                draw(block).padding(.top, i == 0 ? 0 : spacing(from: blocks[i - 1], to: block))
            }
        }
        .transformEnvironment(\.font) { if isAnswer { $0 = TypeStep.threadBody.font(at: size) } }
        .transformEnvironment(\.lineSpacing) { if isAnswer { $0 = Metrics.Spacing.threadLine } }
    }

    private func spacing(from previous: ContextBlock, to block: ContextBlock) -> CGFloat {
        guard isAnswer else { return Metrics.Spacing.s }
        if case .heading = block { return Metrics.Spacing.xl }
        if case .heading = previous { return Metrics.Spacing.s }
        return Metrics.Spacing.m
    }

    @ViewBuilder private func draw(_ block: ContextBlock) -> some View {
        switch block {
        case .heading(let level, let runs):
            let step: TypeStep =
                isAnswer ? (level == 1 ? .threadHeadline : .threadStrong) : (level <= 2 ? .rowTitle : .header)
            Text(runs.attributed).font(step).accessibilityAddTraits(.isHeader)
        case .paragraph(let runs):
            let bold = isAnswer ? TypeStep.threadStrong : paragraph ?? .bodyBold
            let text = Text(runs.attributed(bold: bold.font(at: size)))
            if let paragraph { text.font(paragraph) } else { text }
        case .list(let items):
            ListView(
                items: items, spacing: isAnswer ? Metrics.Spacing.threadListItem : Metrics.Spacing.xs,
                bold: isAnswer ? TypeStep.threadStrong.font(at: size) : nil)
        case .quote(let runs, let source):
            VStack(alignment: .leading, spacing: 2) {
                Text(runs.attributed(bold: isAnswer ? TypeStep.threadStrong.font(at: size) : nil))
                if let source {
                    Text(source.attributed).font(isAnswer ? .threadCaption : .line).foregroundStyle(Palette.muted)
                }
            }
            .padding(.leading, Metrics.Spacing.m).overlay(alignment: .leading) {
                Rectangle().fill(Palette.glass).frame(width: 2)
            }
        case .code(let code):
            Text(code).font(isAnswer ? .codeBlock : .monoDetail).padding(Metrics.Spacing.m).frame(
                maxWidth: .infinity, alignment: .leading
            )
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.control))
        case .table(let head, let rows):
            Grid(alignment: .leading, horizontalSpacing: Metrics.Spacing.l, verticalSpacing: Metrics.Spacing.xs) {
                GridRow {
                    ForEach(Array(head.enumerated()), id: \.offset) { _, c in
                        Text(c.attributed).font(isAnswer ? .threadStrong : .heading)
                    }
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    GridRow { ForEach(Array(row.enumerated()), id: \.offset) { _, c in Text(c.attributed) } }
                }
            }
        case .space: Color.clear.frame(height: Metrics.Spacing.s)
        }
    }
}

private struct ListView: View {
    let items: [ContextListItem]
    let spacing: CGFloat
    let bold: Font?

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    Text(item.marker).foregroundStyle(Palette.muted)
                    VStack(alignment: .leading, spacing: spacing) {
                        Text(item.text.attributed(bold: bold)).fixedSize(horizontal: false, vertical: true)
                        if !item.items.isEmpty { ListView(items: item.items, spacing: spacing, bold: bold) }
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

extension [Inline] {
    /// The runs as one styled text. A web or system link opens; a `life:` name is bold and opens (`life-open:`): `AnswerView` unfolds it, else `RootView` opens it.
    var attributed: AttributedString { attributed(bold: nil) }

    /// `bold`: the font of a bold run, where the text's own font is a fixed weight of the one variable face, which the
    /// strong mark alone leaves unchanged.
    func attributed(bold: Font?) -> AttributedString {
        reduce(into: AttributedString()) { text, run in
            var piece = AttributedString(run.text)
            if run.isBold {
                piece.inlinePresentationIntent = .stronglyEmphasized
                if let bold { piece.font = bold }
            }
            if run.isItalic {
                piece.inlinePresentationIntent = (piece.inlinePresentationIntent ?? []).union(.emphasized)
            }
            if run.isCode { piece.inlinePresentationIntent = .code }
            switch run.link {
            case .web(let url), .system(let url): piece.link = url
            case .life(let ref, _):
                piece.inlinePresentationIntent = .stronglyEmphasized
                piece.link = .lifeOpen(ref, name: run.text)
            case nil: break
            }
            text += piece
        }
    }
}
