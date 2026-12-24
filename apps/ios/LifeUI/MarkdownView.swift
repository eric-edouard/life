import LifeWire
import ContextMarkdown
import SwiftUI

extension EnvironmentValues {
    @Entry public var draftDestinations: Set<String> = []
}

public struct MarkdownView: View {
    @Environment(\.draftDestinations) private var draftDestinations
    @State private var renderedRuns: [RenderedRun] = []
    @State private var renderedSource: String?
    public let text: String
    /// The reading size for this passage, including its lists.
    public var paragraph: TypeStep?
    public var isAnswer = false
    /// The words' colour (a UIKit view takes no `foregroundStyle`).
    public var tone: Color = Palette.fg
    public init(text: String, paragraph: TypeStep? = nil, isAnswer: Bool = false, tone: Color = Palette.fg) {
        (self.text, self.paragraph, self.isAnswer, self.tone) = (text, paragraph, isAnswer, tone)
    }
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.designCatalog) private var catalog

    private static let blockCache: NSCache<NSString, CachedBlocks> = {
        let cache = NSCache<NSString, CachedBlocks>()
        cache.countLimit = 400
        return cache
    }()
    private static let runsCache: NSCache<NSString, CachedRuns> = {
        let cache = NSCache<NSString, CachedRuns>()
        cache.countLimit = 250
        return cache
    }()

    private final class CachedBlocks: NSObject {
        let blocks: [ContextBlock]
        init(_ blocks: [ContextBlock]) { self.blocks = blocks }
    }

    private struct RunStyle: Equatable {
        let catalog: DesignCatalog
        let size: DynamicTypeSize
        let paragraph: TypeStep?
        let isAnswer: Bool
        let tone: Color
        let draftDestinations: Set<String>
    }

    private final class CachedRuns: NSObject {
        let style: RunStyle
        let runs: [RenderedRun]
        init(style: RunStyle, runs: [RenderedRun]) {
            self.style = style
            self.runs = runs
        }
    }
    private var bodyStep: TypeStep { (isAnswer ? TypeStep.threadBody : (paragraph ?? .body15)).resolved(catalog) }
    private var boldStep: TypeStep { (isAnswer ? TypeStep.threadStrong : (paragraph ?? .bodyBold)).resolved(catalog) }
    private var codeStep: TypeStep { (isAnswer ? TypeStep.answerCode : .codeInline).resolved(catalog) }

    /// The faces of a passage's body runs, and of a table's cells.
    private var bodyFaces: InlineFaces { faces(isAnswer ? .threadBody : (paragraph ?? .body15), bold: boldStep) }

    private func faces(_ body: TypeStep, bold: TypeStep? = nil) -> InlineFaces {
        let (body, bold) = (body.resolved(catalog), (bold ?? body).resolved(catalog))
        return InlineFaces(
            body: body.uiFont(at: size), bold: bold.uiFont(at: size), italic: body.uiFont(at: size, italic: true),
            boldItalic: bold.uiFont(at: size, italic: true), code: codeStep.uiFont(at: size), color: UIColor(tone),
            draftDestinations: draftDestinations)
    }

    private var lineSpacing: CGFloat {
        isAnswer ? catalog.number("answer.body.lineSpacing") : (paragraph ?? .body15).lineSpacing ?? 0
    }

    /// The blocks in runs: text blocks together, each quote, code block and table alone; each with its space before.
    private enum Run {
        case words([(ContextBlock, CGFloat)])
        case alone(ContextBlock, CGFloat)
    }

    private enum RenderedRun {
        case words(NSAttributedString, CGFloat)
        case code(NSAttributedString, CGFloat)
        case quote(NSAttributedString, ContextBlock, CGFloat)
        case alone(ContextBlock, CGFloat)
    }

    private func runs(_ blocks: [ContextBlock]) -> [RenderedRun] {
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
        let codeFont = (isAnswer ? TypeStep.answerCode : .monoDetail).resolved(catalog).uiFont(at: size)
        return runs.map { run in
            switch run {
            case .words(let blocks): .words(words(blocks), blocks.first?.1 ?? 0)
            case .alone(let block, let gap):
                switch block {
                case .code(let code):
                    .code(
                        NSAttributedString(
                            string: code,
                            attributes: [.font: codeFont, .foregroundColor: UIColor(tone)]),
                        gap)
                case .quote:
                    .quote(paragraphs(of: block), block, gap)
                default:
                    .alone(block, gap)
                }
            }
        }
    }

    private var cachedRuns: [RenderedRun]? {
        let key = text as NSString
        let style = RunStyle(
            catalog: catalog, size: size, paragraph: paragraph, isAnswer: isAnswer, tone: tone,
            draftDestinations: draftDestinations)
        if let cached = Self.runsCache.object(forKey: key), cached.style == style {
            return cached.runs
        }
        guard let cachedBlocks = Self.blockCache.object(forKey: key) else { return nil }
        let built = runs(cachedBlocks.blocks)
        Self.runsCache.setObject(CachedRuns(style: style, runs: built), forKey: key)
        return built
    }

    public var body: some View {
        // Cache hits resolve synchronously so recycled LazyVStack rows keep their final height on frame 1;
        // cache misses keep the previous visible runs while parsing off the main actor.
        let currentRuns = cachedRuns ?? renderedRuns
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if currentRuns.isEmpty, !text.isEmpty {
                // Give LazyVStack real height on frame 1 before off-main markdown parsing finishes.
                Text(verbatim: text)
                    .font(bodyStep)
                    .foregroundStyle(tone)
                    .lineSpacing(lineSpacing)
            }
            ForEach(Array(currentRuns.enumerated()), id: \.offset) { _, run in
                switch run {
                case .words(let words, let gap):
                    SelectableText(text: words).padding(.top, gap)
                case .code(let code, let gap):
                    SelectableText(text: code)
                        .padding(Metrics.Spacing.m)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.control))
                        .padding(.top, gap)
                case .quote(let words, let block, let gap):
                    quoteView(words, block: block).padding(.top, gap)
                case .alone(let block, let gap): alone(block).padding(.top, gap)
                }
            }
        }
        .task(id: text) {
            let source = text
            let key = source as NSString
            if renderedSource == source, Self.blockCache.object(forKey: key) != nil { return }
            let blocks: [ContextBlock]
            if let cached = Self.blockCache.object(forKey: key) {
                blocks = cached.blocks
            } else {
                blocks = await Self.parse(source)
                guard !Task.isCancelled else { return }
                Self.blockCache.setObject(CachedBlocks(blocks), forKey: key)
            }
            guard !Task.isCancelled else { return }
            let style = RunStyle(
                catalog: catalog, size: size, paragraph: paragraph, isAnswer: isAnswer, tone: tone,
                draftDestinations: draftDestinations)
            let built: [RenderedRun]
            if let cached = Self.runsCache.object(forKey: key), cached.style == style {
                built = cached.runs
            } else {
                built = runs(blocks)
                Self.runsCache.setObject(CachedRuns(style: style, runs: built), forKey: key)
            }
            renderedRuns = built
            renderedSource = source
        }
    }

    @concurrent nonisolated private static func parse(_ text: String) async -> [ContextBlock] {
        ContextMarkdown.blocks(text)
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
        let body = bodyFaces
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
        // One column for every marker, so the words after `9.` and `10.` line up.
        let markerWidth =
            items.map { ($0.marker as NSString).size(withAttributes: [.font: faces.body]).width }.max() ?? 0
        for (i, item) in items.enumerated() {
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

    @ViewBuilder private func quoteView(_ words: NSAttributedString, block: ContextBlock) -> some View {
        // A quote stands apart from Life's words: a quiet bar at its left, as on a matter's evidence; where it came
        // from under it, opening the message when Life links it.
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            SelectableText(text: words)
                .padding(.leading, Metrics.Spacing.content)
                .overlay(alignment: .leading) {
                    Capsule().fill(Palette.muted).frame(width: Metrics.Spacing.optical).accessibilityHidden(true)
                }
            if case .quote(_, let source) = block, let source {
                QuoteSourceRow(source: QuoteSource(source), step: isAnswer ? .threadCaption : .line)
            }
        }
    }

    @ViewBuilder private func alone(_ block: ContextBlock) -> some View {
        switch block {
        case .table(let head, let rows):
            Grid(alignment: .leading, horizontalSpacing: Metrics.Spacing.l, verticalSpacing: Metrics.Spacing.xs) {
                GridRow {
                    ForEach(Array(head.enumerated()), id: \.offset) { _, c in
                        let headStep: TypeStep = isAnswer ? .threadStrong : .heading
                        Text(c.styled(faces(headStep)).forText).font(headStep)
                    }
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, c in
                            Text(c.styled(bodyFaces).forText)
                        }
                    }
                }
            }
            .font(bodyStep)
            .foregroundStyle(tone)
            .textSelection(.enabled)
        default: EmptyView()
        }
    }
}
