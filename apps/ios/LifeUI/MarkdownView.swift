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
    @State private var liveRenderedChunks: [LiveChunk] = []
    @State private var latestLiveText = ""
    @State private var throttledLiveText = ""
    @State private var lastLiveFlush: ContinuousClock.Instant?
    @State private var pendingLiveFlush: Task<Void, Never>?
    public let text: String
    /// The reading size for this passage, including its lists.
    public var paragraph: TypeStep?
    public var isAnswer = false
    /// Live-streaming mode: freezes completed blocks in cache and heals/throttles the active tail (~30 fps).
    public var isLive = false
    /// When false, neither Life refs nor web/system links are styled or resolved (e.g. plugin chat).
    public var allowsLinks = true
    /// The words' colour (a UIKit view takes no `foregroundStyle`).
    public var tone: Color = Palette.fg
    public init(
        text: String, paragraph: TypeStep? = nil, isAnswer: Bool = false, isLive: Bool = false,
        allowsLinks: Bool = true, tone: Color = Palette.fg
    ) {
        (self.text, self.paragraph, self.isAnswer, self.isLive, self.allowsLinks, self.tone) = (
            text, paragraph, isAnswer, isLive, allowsLinks, tone
        )
    }
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
        let allowsLinks: Bool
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
            draftDestinations: draftDestinations, allowsLinks: allowsLinks)
    }

    private var lineSpacing: CGFloat {
        isAnswer ? catalog.number("answer.body.lineSpacing") : (paragraph ?? .body15).lineSpacing ?? 0
    }

    private enum RenderedRun {
        case words(NSAttributedString, CGFloat)
        case code(NSAttributedString, CGFloat)
        case quote(NSAttributedString, ContextBlock, CGFloat)
        case alone(ContextBlock, CGFloat)
    }

    private func runs(_ blocks: [ContextBlock]) -> [RenderedRun] {
        var result: [RenderedRun] = []
        var passage: [(ContextBlock, CGFloat)] = []
        var extra: CGFloat = 0
        // Scoped to this style and render. A live table or code block needs no prose fonts.
        lazy var prose = bodyFaces
        lazy var codeFont = (isAnswer ? TypeStep.answerCode : .monoDetail).resolved(catalog).uiFont(at: size)
        func flush() {
            guard let first = passage.first else { return }
            result.append(.words(words(passage, body: prose), first.1))
            passage.removeAll(keepingCapacity: true)
        }
        for (i, block) in blocks.enumerated() {
            let gap = (i == 0 ? 0 : spacing(from: blocks[i - 1], to: block)) + extra
            extra = 0
            switch block {
            case .space: extra = Metrics.Spacing.s
            case .code(let code):
                flush()
                let text = NSAttributedString(
                    string: code, attributes: [.font: codeFont, .foregroundColor: UIColor(tone)])
                result.append(.code(text, gap))
            case .quote:
                flush()
                result.append(.quote(paragraphs(of: block, body: prose), block, gap))
            case .table:
                flush()
                result.append(.alone(block, gap))
            default: passage.append((block, gap))
            }
        }
        flush()
        return result
    }

    private func cachedRuns(for source: String) -> (blocks: [ContextBlock], runs: [RenderedRun])? {
        let key = source as NSString
        let style = RunStyle(
            catalog: catalog, size: size, paragraph: paragraph, isAnswer: isAnswer, allowsLinks: allowsLinks,
            tone: tone, draftDestinations: draftDestinations)
        guard let cachedBlocks = Self.blockCache.object(forKey: key) else { return nil }
        let blocks = cachedBlocks.blocks
        if let cached = Self.runsCache.object(forKey: key), cached.style == style {
            return (blocks, cached.runs)
        }
        let built = runs(blocks)
        Self.runsCache.setObject(CachedRuns(style: style, runs: built), forKey: key)
        return (blocks, built)
    }

    private var cachedRuns: [RenderedRun]? {
        cachedRuns(for: text)?.runs
    }

    /// Coalesces rapid streaming deltas onto a ~30 fps cadence without starving updates during continuous streams.
    private func scheduleLiveUpdate(_ current: String) {
        latestLiveText = current
        let interval = Duration.milliseconds(33)
        let now = ContinuousClock.now
        if let last = lastLiveFlush, now - last < interval {
            guard pendingLiveFlush == nil else { return }
            let remaining = interval - (now - last)
            pendingLiveFlush = Task {
                do { try await Task.sleep(for: remaining) } catch { return }
                guard !Task.isCancelled else { return }
                throttledLiveText = latestLiveText
                lastLiveFlush = .now
                pendingLiveFlush = nil
            }
        } else {
            pendingLiveFlush?.cancel()
            pendingLiveFlush = nil
            throttledLiveText = current
            lastLiveFlush = now
        }
    }

    private struct LiveChunk {
        /// Its place: the block being written keeps its view, and its words' fade, once the next one starts.
        let id: Int
        let runs: [RenderedRun]
        let topGap: CGFloat
    }

    private func buildLiveChunks(for source: String) async -> [LiveChunk] {
        guard !source.isEmpty else { return [] }
        let (settled, active) = ContextMarkdown.splitStreamingBlocks(source)
        var chunks: [LiveChunk] = []
        var previousBlock: ContextBlock?
        var previousRun: RenderedRun?
        // The finished answer draws text beside text as one passage: its line spacing stands between them there too, so
        // nothing moves once it is written.
        func gap(before block: ContextBlock, _ run: RenderedRun?) -> CGFloat {
            guard let previousBlock else { return 0 }
            let apart = gapBetween(previousBlock, and: block)
            guard case .words? = previousRun, case .words? = run else { return apart }
            return apart + lineSpacing
        }

        for (index, chunk) in settled.enumerated() {
            let key = chunk as NSString
            if Self.blockCache.object(forKey: key) == nil {
                let parsed = await Self.parse(chunk)
                guard !Task.isCancelled else { return [] }
                Self.blockCache.setObject(CachedBlocks(parsed), forKey: key)
            }
            guard let resolved = cachedRuns(for: chunk), !resolved.blocks.isEmpty else { continue }
            let topGap = gap(before: resolved.blocks[0], resolved.runs.first)
            chunks.append(LiveChunk(id: index, runs: resolved.runs, topGap: topGap))
            previousBlock = resolved.blocks.last
            previousRun = resolved.runs.last ?? previousRun
        }

        if !active.isEmpty {
            let activeBlocks = await Self.parseStreaming(active)
            guard !Task.isCancelled else { return [] }
            if !activeBlocks.isEmpty {
                let written = runs(activeBlocks)
                let topGap = gap(before: activeBlocks[0], written.first)
                chunks.append(LiveChunk(id: settled.count, runs: written, topGap: topGap))
            }
        }

        return chunks
    }

    private func gapBetween(_ previous: ContextBlock, and next: ContextBlock) -> CGFloat {
        if case .space = previous { return spacing(from: previous, to: next) + Metrics.Spacing.s }
        return spacing(from: previous, to: next)
    }

    /// Completed passages keep the same immutable attributed string while the tail grows.
    /// Environment changes still reach the native view, including selection actions and Reduce Motion.
    nonisolated private struct Passage: View, Equatable {
        let text: NSAttributedString
        let isWriting: Bool

        nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.text === rhs.text && lhs.isWriting == rhs.isWriting
        }

        var body: some View { SelectableText(text: text, revealsNewWords: isWriting) }
    }

    @ViewBuilder private func runStack(_ items: [RenderedRun]) -> some View {
        ForEach(items.enumerated(), id: \.offset) { _, run in
            switch run {
            case .words(let words, let gap):
                Passage(text: words, isWriting: isWriting).equatable().padding(.top, gap)
            case .code(let code, let gap):
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    SelectableText(text: code, revealsNewWords: isWriting)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if !isLive {
                        HStack {
                            Spacer(minLength: Metrics.Spacing.zero)
                            CopyButton(text: code.string, label: GlanceCopy.copy)
                        }
                    }
                }
                .padding(Metrics.Spacing.m)
                .card(Palette.card, radius: Metrics.Radius.control)
                .padding(.top, gap)
            case .quote(let words, let block, let gap):
                quoteView(words, block: block).padding(.top, gap)
            case .alone(let block, let gap): alone(block).padding(.top, gap)
            }
        }
    }

    /// Drawn block by block as it is written, and until its last words are in.
    private var isWriting: Bool { isLive || !liveRenderedChunks.isEmpty }

    public var body: some View {
        // Cache hits resolve synchronously so recycled LazyVStack rows keep their final height on frame 1;
        // cache misses keep the previous visible runs while parsing off the main actor.
        let liveSource = throttledLiveText.isEmpty ? text : throttledLiveText
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if isWriting {
                if liveRenderedChunks.isEmpty, !liveSource.isEmpty {
                    // Its room alone: the words come in with their fade a moment later.
                    Text(verbatim: liveSource)
                        .font(bodyStep)
                        .foregroundStyle(tone)
                        .lineSpacing(lineSpacing)
                        .opacity(reduceMotion ? 1 : 0)
                }
                ForEach(liveRenderedChunks, id: \.id) { chunk in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        runStack(chunk.runs)
                    }
                    .padding(.top, chunk.topGap)
                }
            } else {
                let currentRuns = cachedRuns ?? renderedRuns
                if currentRuns.isEmpty, !text.isEmpty {
                    // Give LazyVStack real height on frame 1 before off-main markdown parsing finishes.
                    Text(verbatim: text)
                        .font(bodyStep)
                        .foregroundStyle(tone)
                        .lineSpacing(lineSpacing)
                }
                runStack(currentRuns)
            }
        }
        .onChange(of: text, initial: true) { _, current in
            guard isLive else { return }
            scheduleLiveUpdate(current)
        }
        .onChange(of: isLive) { _, live in
            if live {
                scheduleLiveUpdate(text)
            } else {
                pendingLiveFlush?.cancel()
                pendingLiveFlush = nil
            }
        }
        .onDisappear {
            pendingLiveFlush?.cancel()
            pendingLiveFlush = nil
        }
        .task(id: isLive ? liveSource : nil) {
            guard isLive else { return }
            let chunks = await buildLiveChunks(for: liveSource)
            guard !Task.isCancelled else { return }
            liveRenderedChunks = chunks
        }
        .task(id: isLive ? nil : text) {
            guard !isLive else { return }
            let source = text
            let key = source as NSString
            // Its last words come with its end: they fade in like the others before it is drawn as a whole.
            if !liveRenderedChunks.isEmpty, !reduceMotion {
                do { try await fadeInLastWords(of: source) } catch { return }
            }
            if renderedSource == source, Self.blockCache.object(forKey: key) != nil {
                liveRenderedChunks = []
                return
            }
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
                catalog: catalog, size: size, paragraph: paragraph, isAnswer: isAnswer, allowsLinks: allowsLinks,
                tone: tone, draftDestinations: draftDestinations)
            let built: [RenderedRun]
            if let cached = Self.runsCache.object(forKey: key), cached.style == style {
                built = cached.runs
            } else {
                built = runs(blocks)
                Self.runsCache.setObject(CachedRuns(style: style, runs: built), forKey: key)
            }
            renderedRuns = built
            renderedSource = source
            liveRenderedChunks = []
            throttledLiveText = ""
        }
    }

    /// Returns once they are in; throws when the answer changes meanwhile.
    private func fadeInLastWords(of source: String) async throws {
        let chunks = await buildLiveChunks(for: source)
        try Task.checkCancellation()
        liveRenderedChunks = chunks
        try await Task.sleep(for: .seconds(RevealInk.duration))
    }

    @concurrent nonisolated private static func parse(_ text: String) async -> [ContextBlock] {
        ContextMarkdown.blocks(text)
    }

    /// Pre-parses upcoming off-screen markdown strings off the main actor so scrolling up hits `blockCache` on frame 1.
    public static func prewarm(_ texts: [String]) async {
        let missing = texts.filter { !$0.isEmpty && blockCache.object(forKey: $0 as NSString) == nil }
        guard !missing.isEmpty else { return }
        for source in missing {
            guard !Task.isCancelled else { return }
            let blocks = await parse(source)
            guard !Task.isCancelled else { return }
            blockCache.setObject(CachedBlocks(blocks), forKey: source as NSString)
        }
    }

    @concurrent nonisolated private static func parseStreaming(_ text: String) async -> [ContextBlock] {
        ContextMarkdown.streamingBlocks(text)
    }

    private func spacing(from previous: ContextBlock, to block: ContextBlock) -> CGFloat {
        guard isAnswer else { return Metrics.Spacing.s }
        if case .heading = block { return catalog.number("answer.headingBefore") }
        if case .heading = previous { return catalog.number("answer.headingAfter") }
        return catalog.number("answer.paragraphGap")
    }

    /// One run of text blocks as one string: each block's paragraphs, its first spaced from the block before.
    private func words(_ blocks: [(ContextBlock, CGFloat)], body: InlineFaces) -> NSAttributedString {
        let out = NSMutableAttributedString()
        for (i, (block, gap)) in blocks.enumerated() {
            let piece = paragraphs(of: block, body: body)
            guard piece.length > 0 else { continue }
            if out.length > 0 { out.append(NSAttributedString(string: "\n")) }
            if i > 0 { piece.spaceBefore(gap) }
            out.append(piece)
        }
        return out
    }

    private func paragraphs(of block: ContextBlock, body: InlineFaces) -> NSMutableAttributedString {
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
            SelectableText(text: words, revealsNewWords: isWriting)
                .padding(.leading, Metrics.Spacing.content)
                .overlay(alignment: .leading) {
                    Capsule().fill(Palette.muted).frame(width: Metrics.Spacing.optical).accessibilityHidden(true)
                }
            if allowsLinks, case .quote(_, let source) = block, let source {
                QuoteSourceRow(source: QuoteSource(source), step: isAnswer ? .threadCaption : .line)
            }
        }
    }

    /// As a table streams, only changed cells need to rebuild their attributed text.
    private struct TableCell: View, Equatable {
        let runs: [Inline]
        let faces: InlineFaces

        var body: some View { Text(runs.styled(faces).forText) }
    }

    @ViewBuilder private func alone(_ block: ContextBlock) -> some View {
        switch block {
        case .table(let head, let rows):
            let headStep: TypeStep = isAnswer ? .threadStrong : .heading
            let header = faces(headStep)
            let cells = bodyFaces
            Grid(alignment: .leading, horizontalSpacing: Metrics.Spacing.l, verticalSpacing: Metrics.Spacing.xs) {
                GridRow {
                    ForEach(head.enumerated(), id: \.offset) { _, c in
                        TableCell(runs: c, faces: header).equatable().font(headStep)
                    }
                }
                ForEach(rows.enumerated(), id: \.offset) { _, row in
                    GridRow {
                        ForEach(row.enumerated(), id: \.offset) { _, c in
                            TableCell(runs: c, faces: cells).equatable()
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
