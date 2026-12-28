import Foundation
import LifeWire
import SwiftUI

/// Renders chat and draft messages using the room's verified `formatting` contract (`ChatFormatting`), preserving
/// auto-detected URLs, `@mentions`, and visible link destinations on approval drafts.
///
/// Performance-critical for 60/120fps chat scrolling:
/// - Conforms to `Equatable` so SwiftUI skips diffing unchanged bubbles.
/// - Synchronous on first frame (zero async pop-in or layout recalculation).
/// - Single bounded `NSCache` lookup per `body` returns pre-parsed, pre-styled `RenderPlan` (both single-block and
///   multi-block, with and without mentions) and fast-paths plain messages with a zero-allocation UTF-8 scan.
public struct ChatFormattedText: View, Equatable {
    public let text: String
    public let formatting: [String]?
    public let channel: String?
    public let linkColour: Color
    public let ink: Color
    public var mentions: [RequestForOwner.Draft.Mention] = []
    public var mentionColour: Color = Palette.ai
    public var showLinkDestinations: Bool = false

    public init(
        text: String,
        formatting: [String]?,
        channel: String?,
        linkColour: Color,
        ink: Color,
        mentions: [RequestForOwner.Draft.Mention] = [],
        mentionColour: Color = Palette.ai,
        showLinkDestinations: Bool = false
    ) {
        self.text = text
        self.formatting = formatting
        self.channel = channel
        self.linkColour = linkColour
        self.ink = ink
        self.mentions = mentions
        self.mentionColour = mentionColour
        self.showLinkDestinations = showLinkDestinations
    }

    public var body: some View {
        let plan = Self.renderPlan(
            for: text,
            formatting: formatting,
            channel: channel,
            linkColour: linkColour,
            mentions: mentions,
            mentionColour: mentionColour,
            showLinkDestinations: showLinkDestinations
        )
        Group {
            switch plan {
            case .single(let attributed):
                Text(attributed)
            case .blocks(let blocks):
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                        blockView(block)
                    }
                }
            }
        }
        .tint(linkColour)
    }

    @ViewBuilder
    private func blockView(_ block: RenderedBlock) -> some View {
        switch block {
        case .text(let attributed):
            Text(attributed)
        case .codeBlock(let code, let isRich):
            if isRich {
                Text(verbatim: code)
                    .font(.system(.footnote, design: .monospaced))
                    .padding(.horizontal, Metrics.Spacing.s)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .background(ink.opacity(Metrics.Opacity.wash), in: .rect(cornerRadius: Metrics.Radius.control))
            } else {
                Text(verbatim: code)
            }
        case .blockquote(let content, let isRich):
            if isRich {
                Text(content)
                    .padding(.leading, Metrics.Spacing.s)
                    .overlay(alignment: .leading) {
                        ink.opacity(Metrics.Opacity.dim).frame(width: Metrics.Stroke.quoteBar)
                    }
            } else {
                Text(content)
            }
        case .list(let items):
            VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                        Text(item.prefix).foregroundStyle(ink.opacity(Metrics.Opacity.dim + Metrics.Opacity.faded))
                        Text(item.content)
                    }
                }
            }
        case .table(let lines):
            VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line)
                }
            }
        }
    }

    // MARK: - Cached RenderPlan & AttributedString builders

    private enum RenderedBlock {
        case text(AttributedString)
        case codeBlock(String, isRich: Bool)
        case blockquote(AttributedString, isRich: Bool)
        case list([(prefix: String, content: AttributedString)])
        case table([String])
    }

    private enum RenderPlan {
        case single(AttributedString)
        case blocks([RenderedBlock])
    }

    private final class CachedPlan: NSObject {
        let value: RenderPlan
        init(_ value: RenderPlan) { self.value = value }
    }

    private final class CachedAttributed: NSObject {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private static let linkDetector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    private static let planCache: NSCache<NSString, CachedPlan> = {
        let cache = NSCache<NSString, CachedPlan>()
        cache.countLimit = 600
        return cache
    }()

    private static let attributedCache: NSCache<NSString, CachedAttributed> = {
        let cache = NSCache<NSString, CachedAttributed>()
        cache.countLimit = 600
        return cache
    }()

    private static func cacheKey(
        text: String,
        formatting: [String]?,
        channel: String?,
        mentions: [RequestForOwner.Draft.Mention],
        mentionColour: Color,
        showLinkDestinations: Bool
    ) -> NSString {
        let syntax = ChatFormatting.syntax(forChannel: channel)
        let fmtKey = formatting?.joined(separator: ",") ?? ""
        let mentionKey =
            mentions.isEmpty
            ? ""
            : "\(mentions.map(\.name).joined(separator: "\u{1F}"))|\(mentionColour)"
        return "\(syntax.rawValue)|\(fmtKey)|\(showLinkDestinations ? "1" : "0")|\(mentionKey)|\(text)" as NSString
    }

    private static func renderPlan(
        for text: String,
        formatting: [String]?,
        channel: String?,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention],
        mentionColour: Color,
        showLinkDestinations: Bool
    ) -> RenderPlan {
        let key = cacheKey(
            text: text, formatting: formatting, channel: channel,
            mentions: mentions, mentionColour: mentionColour,
            showLinkDestinations: showLinkDestinations
        )
        if let cached = planCache.object(forKey: key) {
            return cached.value
        }

        let plan: RenderPlan
        if formatting?.isEmpty ?? true || !ChatFormatting.mayContainFormatting(text) {
            plan = .single(
                plainAttributed(text, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour)
            )
        } else {
            let supported = Set(formatting ?? [])
            let syntax = ChatFormatting.syntax(forChannel: channel)
            let blocks = ChatFormatting.parseBlocks(text, syntax: syntax)
            let hasVisualBlocks = blocks.contains { block in
                switch block {
                case .blockquote: return supported.contains("blockquote")
                case .codeBlock: return supported.contains("code_block")
                case .list(let ordered, _, _):
                    return ordered ? supported.contains("ordered_list") : supported.contains("unordered_list")
                case .heading: return supported.contains("headers") || supported.contains("bold")
                case .table: return true
                case .paragraph: return false
                }
            }
            if !hasVisualBlocks {
                let single = buildFlatAttributed(
                    text: text, blocks: blocks, supported: supported, linkColour: linkColour,
                    mentions: mentions, mentionColour: mentionColour,
                    showLinkDestinations: showLinkDestinations
                )
                plan = .single(single)
            } else {
                let rendered: [RenderedBlock] = blocks.compactMap { block in
                    switch block {
                    case .paragraph(let lines):
                        return .text(
                            renderLines(
                                lines, supported: supported, linkColour: linkColour,
                                mentions: mentions, mentionColour: mentionColour,
                                showLinkDestinations: showLinkDestinations
                            ))
                    case .heading(_, let children):
                        let wrapped: [ChatFormatting.InlineNode] =
                            supported.contains("headers") || supported.contains("bold") ? [.bold(children)] : children
                        return .text(
                            renderLines(
                                [wrapped], supported: supported, linkColour: linkColour,
                                mentions: mentions, mentionColour: mentionColour,
                                showLinkDestinations: showLinkDestinations
                            ))
                    case .codeBlock(_, let code):
                        return .codeBlock(code, isRich: supported.contains("code_block"))
                    case .blockquote(let lines):
                        return .blockquote(
                            renderLines(
                                lines, supported: supported, linkColour: linkColour,
                                mentions: mentions, mentionColour: mentionColour,
                                showLinkDestinations: showLinkDestinations
                            ),
                            isRich: supported.contains("blockquote")
                        )
                    case .list(let ordered, let start, let items):
                        let isRich = ordered ? supported.contains("ordered_list") : supported.contains("unordered_list")
                        let renderedItems = items.enumerated().map { idx, item in
                            let prefix =
                                ordered
                                ? "\(item.marker > 0 ? item.marker : start + idx)." : (isRich ? "•" : "-")
                            let content = renderLines(
                                [item.children], supported: supported, linkColour: linkColour,
                                mentions: mentions, mentionColour: mentionColour,
                                showLinkDestinations: showLinkDestinations
                            )
                            return (prefix: prefix, content: content)
                        }
                        return .list(renderedItems)
                    case .table(let headers, let rows):
                        let head = headers.map(ChatFormatting.plainOfInlines)
                        let lines = rows.compactMap { row -> String? in
                            let line = row.enumerated().compactMap { idx, cell -> String? in
                                let val = ChatFormatting.plainOfInlines(cell)
                                guard !val.isEmpty else { return nil }
                                return idx < head.count && !head[idx].isEmpty ? "\(head[idx]): \(val)" : val
                            }.joined(separator: " · ")
                            return line.isEmpty ? nil : line
                        }
                        return lines.isEmpty ? nil : .table(lines)
                    }
                }
                plan =
                    rendered.isEmpty
                    ? .single(
                        plainAttributed(text, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour))
                    : .blocks(rendered)
            }
        }

        planCache.setObject(CachedPlan(plan), forKey: key)
        return plan
    }

    /// Builds a single `AttributedString` for inline or compact contexts (`DraftWords`, recent chat strips).
    public static func attributed(
        _ text: String,
        formatting: [String]?,
        channel: String?,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention] = [],
        mentionColour: Color = Palette.ai,
        showLinkDestinations: Bool = false
    ) -> AttributedString {
        let key = cacheKey(
            text: text, formatting: formatting, channel: channel,
            mentions: mentions, mentionColour: mentionColour,
            showLinkDestinations: showLinkDestinations
        )
        if let cached = attributedCache.object(forKey: key) {
            return cached.value
        }

        let result: AttributedString
        if formatting?.isEmpty ?? true || !ChatFormatting.mayContainFormatting(text) {
            result = plainAttributed(
                text, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour
            )
        } else {
            let supported = Set(formatting ?? [])
            let syntax = ChatFormatting.syntax(forChannel: channel)
            let blocks = ChatFormatting.parseBlocks(text, syntax: syntax)
            result = buildFlatAttributed(
                text: text, blocks: blocks, supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
        }

        attributedCache.setObject(CachedAttributed(result), forKey: key)
        return result
    }

    private static func buildFlatAttributed(
        text: String,
        blocks: [ChatFormatting.BlockNode],
        supported: Set<String>,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention],
        mentionColour: Color,
        showLinkDestinations: Bool
    ) -> AttributedString {
        var out = AttributedString()
        for (idx, block) in blocks.enumerated() {
            if idx > 0 { out.append(AttributedString("\n\n")) }
            out.append(
                flatBlockAttributed(
                    block, supported: supported, linkColour: linkColour,
                    mentions: mentions, mentionColour: mentionColour,
                    showLinkDestinations: showLinkDestinations
                ))
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !String(out.characters).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? out
            : plainAttributed(text, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour)
    }

    private static func flatBlockAttributed(
        _ block: ChatFormatting.BlockNode,
        supported: Set<String>,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention],
        mentionColour: Color,
        showLinkDestinations: Bool
    ) -> AttributedString {
        switch block {
        case .paragraph(let lines):
            return renderLines(
                lines, supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
        case .heading(_, let children):
            let wrapped: [ChatFormatting.InlineNode] =
                supported.contains("headers") || supported.contains("bold") ? [.bold(children)] : children
            return renderLines(
                [wrapped], supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
        case .codeBlock(_, let code):
            var part = AttributedString(code)
            if supported.contains("code_block") {
                part.inlinePresentationIntent = .code
            }
            return part
        case .blockquote(let lines):
            var out = AttributedString()
            for (i, line) in lines.enumerated() {
                if i > 0 { out.append(AttributedString("\n")) }
                out.append(AttributedString(supported.contains("blockquote") ? "┃ " : "> "))
                out.append(
                    renderLines(
                        [line], supported: supported, linkColour: linkColour,
                        mentions: mentions, mentionColour: mentionColour,
                        showLinkDestinations: showLinkDestinations
                    ))
            }
            return out
        case .list(let ordered, let start, let items):
            let isRich = ordered ? supported.contains("ordered_list") : supported.contains("unordered_list")
            var out = AttributedString()
            for (idx, item) in items.enumerated() {
                if idx > 0 { out.append(AttributedString("\n")) }
                let prefix = ordered ? "\(item.marker > 0 ? item.marker : start + idx). " : (isRich ? "• " : "- ")
                out.append(AttributedString(prefix))
                out.append(
                    renderLines(
                        [item.children], supported: supported, linkColour: linkColour,
                        mentions: mentions, mentionColour: mentionColour,
                        showLinkDestinations: showLinkDestinations
                    ))
            }
            return out
        case .table(let headers, let rows):
            let head = headers.map(ChatFormatting.plainOfInlines)
            let lines = rows.compactMap { row -> String? in
                let cols = row.enumerated().compactMap { idx, cell -> String? in
                    let val = ChatFormatting.plainOfInlines(cell)
                    guard !val.isEmpty else { return nil }
                    return idx < head.count && !head[idx].isEmpty ? "\(head[idx]): \(val)" : val
                }.joined(separator: " · ")
                return cols.isEmpty ? nil : cols
            }.joined(separator: "\n")
            return AttributedString(lines)
        }
    }

    private static func renderLines(
        _ lines: [[ChatFormatting.InlineNode]],
        supported: Set<String>,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention],
        mentionColour: Color,
        showLinkDestinations: Bool
    ) -> AttributedString {
        var out = AttributedString()
        for (idx, line) in lines.enumerated() {
            if idx > 0 { out.append(AttributedString("\n")) }
            for node in line {
                out.append(
                    renderInline(
                        node, supported: supported, linkColour: linkColour,
                        mentions: mentions, mentionColour: mentionColour,
                        showLinkDestinations: showLinkDestinations
                    ))
            }
        }
        return out
    }

    private static func renderInline(
        _ node: ChatFormatting.InlineNode,
        supported: Set<String>,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention],
        mentionColour: Color,
        showLinkDestinations: Bool
    ) -> AttributedString {
        switch node {
        case .text(let s):
            return plainAttributed(s, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour)
        case .inlineCode(let s):
            var part = AttributedString(s)
            if supported.contains("inline_code") {
                part.inlinePresentationIntent = .code
            }
            return part
        case .bold(let children):
            var part = renderLines(
                [children], supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
            if supported.contains("bold") {
                part.mergeIntent(.stronglyEmphasized)
            }
            return part
        case .italic(let children):
            var part = renderLines(
                [children], supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
            if supported.contains("italic") {
                part.mergeIntent(.emphasized)
            }
            return part
        case .strikethrough(let children):
            var part = renderLines(
                [children], supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
            if supported.contains("strikethrough") {
                part.strikethroughStyle = .single
            }
            return part
        case .underline(let children):
            var part = renderLines(
                [children], supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
            if supported.contains("underline") {
                part.underlineStyle = .single
            }
            return part
        case .spoiler(let children):
            var part = renderLines(
                [children], supported: supported, linkColour: linkColour,
                mentions: mentions, mentionColour: mentionColour,
                showLinkDestinations: showLinkDestinations
            )
            if supported.contains("spoiler") {
                part.backgroundColor = Palette.fg.opacity(Metrics.Opacity.wash)
            }
            return part
        case .image(let alt, let href, let safe):
            return plainAttributed(
                ChatFormatting.imageAsPlain(alt: alt, href: href, safe: safe),
                linkColour: linkColour, mentions: [], mentionColour: mentionColour
            )
        case .link(let children, let href, let safe, let misleading):
            if supported.contains("inline_link"), safe, !misleading, let url = URL(string: href) {
                var part = renderLines(
                    [children], supported: supported, linkColour: linkColour,
                    mentions: mentions, mentionColour: mentionColour,
                    showLinkDestinations: showLinkDestinations
                )
                part.link = url
                part.foregroundColor = linkColour
                part.underlineStyle = .single
                if showLinkDestinations,
                    let suffixText = ChatFormatting.approvalDestinationSuffix(
                        label: ChatFormatting.plainOfInlines(children), href: href
                    )
                {
                    var suffix = AttributedString(suffixText)
                    suffix.foregroundColor = Palette.muted
                    part.append(suffix)
                }
                return part
            }
            let plain = ChatFormatting.linkAsPlain(
                label: ChatFormatting.plainOfInlines(children), href: href, safe: safe
            )
            return plainAttributed(plain, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour)
        }
    }

    private static func plainAttributed(
        _ text: String,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention],
        mentionColour: Color
    ) -> AttributedString {
        var words: AttributedString
        if mentions.isEmpty {
            words = AttributedString(text)
        } else {
            words = AttributedString()
            for run in RequestForOwner.Draft.TextRun.runs(in: text, mentions: mentions) {
                var part = AttributedString(run.text)
                if run.isMention {
                    part.foregroundColor = mentionColour
                    part.inlinePresentationIntent = .stronglyEmphasized
                }
                words.append(part)
            }
        }
        if let detector = linkDetector,
            text.contains(".") || text.contains("://") || text.contains("@")
        {
            for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                guard let url = match.url, let range = Range(match.range, in: text),
                    let start = AttributedString.Index(range.lowerBound, within: words),
                    let end = AttributedString.Index(range.upperBound, within: words)
                else { continue }
                words[start..<end].link = url
                words[start..<end].foregroundColor = linkColour
            }
        }
        return words
    }
}

private extension AttributedString {
    mutating func mergeIntent(_ intent: InlinePresentationIntent) {
        for run in runs {
            var next = run.inlinePresentationIntent ?? []
            next.insert(intent)
            self[run.range].inlinePresentationIntent = next
        }
    }
}
