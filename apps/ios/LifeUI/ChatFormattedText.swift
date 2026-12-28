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
        linkColour: Color,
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
        return
            "\(syntax.rawValue)|\(fmtKey)|\(showLinkDestinations ? "1" : "0")|\(linkColour)|\(mentionKey)|\(text)"
            as NSString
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
            text: text, formatting: formatting, channel: channel, linkColour: linkColour,
            mentions: mentions, mentionColour: mentionColour,
            showLinkDestinations: showLinkDestinations
        )
        if let cached = planCache.object(forKey: key) {
            return cached.value
        }

        let plan: RenderPlan
        if formatting?.isEmpty ?? true || !ChatFormatting.mayContainFormatting(text) {
            plan = .single(
                attributedFromRuns(
                    ChatFormatting.renderMessageStyledRuns(
                        text, formatting: nil, channel: channel, mentions: mentions,
                        showLinkDestinations: showLinkDestinations
                    ),
                    linkColour: linkColour, mentionColour: mentionColour
                )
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
                let runs = ChatFormatting.renderMessageStyledRuns(
                    text, formatting: formatting, channel: channel, mentions: mentions,
                    showLinkDestinations: showLinkDestinations
                )
                plan = .single(attributedFromRuns(runs, linkColour: linkColour, mentionColour: mentionColour))
            } else {
                let rendered: [RenderedBlock] = blocks.compactMap { block in
                    switch block {
                    case .paragraph(let lines):
                        return .text(
                            attributedFromRuns(
                                ChatFormatting.renderStyledRuns(
                                    lines: lines, supported: supported, mentions: mentions,
                                    showLinkDestinations: showLinkDestinations
                                ),
                                linkColour: linkColour, mentionColour: mentionColour
                            ))
                    case .heading(_, let children):
                        let wrapped: [ChatFormatting.InlineNode] =
                            supported.contains("headers") || supported.contains("bold")
                            ? [.bold(children, delim: "**")] : children
                        return .text(
                            attributedFromRuns(
                                ChatFormatting.renderStyledRuns(
                                    lines: [wrapped], supported: supported, mentions: mentions,
                                    showLinkDestinations: showLinkDestinations
                                ),
                                linkColour: linkColour, mentionColour: mentionColour
                            ))
                    case .codeBlock(_, let code, let raw):
                        let isRich = supported.contains("code_block")
                        return .codeBlock(isRich ? code : raw, isRich: isRich)
                    case .blockquote(let lines):
                        return .blockquote(
                            attributedFromRuns(
                                ChatFormatting.renderStyledRuns(
                                    lines: lines, supported: supported, mentions: mentions,
                                    showLinkDestinations: showLinkDestinations
                                ),
                                linkColour: linkColour, mentionColour: mentionColour
                            ),
                            isRich: supported.contains("blockquote")
                        )
                    case .list(let ordered, let start, let items):
                        let isRich = ordered ? supported.contains("ordered_list") : supported.contains("unordered_list")
                        let renderedItems = items.enumerated().map { idx, item in
                            let prefix =
                                ordered
                                ? "\(item.marker > 0 ? item.marker : start + idx)." : (isRich ? "•" : "-")
                            let content = attributedFromRuns(
                                ChatFormatting.renderStyledRuns(
                                    lines: [item.children], supported: supported, mentions: mentions,
                                    showLinkDestinations: showLinkDestinations
                                ),
                                linkColour: linkColour, mentionColour: mentionColour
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
                        attributedFromRuns(
                            ChatFormatting.renderMessageStyledRuns(
                                text, formatting: nil, channel: channel, mentions: mentions,
                                showLinkDestinations: showLinkDestinations
                            ),
                            linkColour: linkColour, mentionColour: mentionColour
                        ))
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
            text: text, formatting: formatting, channel: channel, linkColour: linkColour,
            mentions: mentions, mentionColour: mentionColour,
            showLinkDestinations: showLinkDestinations
        )
        if let cached = attributedCache.object(forKey: key) {
            return cached.value
        }

        let runs = ChatFormatting.renderMessageStyledRuns(
            text, formatting: formatting, channel: channel, mentions: mentions,
            showLinkDestinations: showLinkDestinations
        )
        let result = attributedFromRuns(runs, linkColour: linkColour, mentionColour: mentionColour)
        attributedCache.setObject(CachedAttributed(result), forKey: key)
        return result
    }

    private static func attributedFromRuns(
        _ runs: [ChatFormatting.StyledRun],
        linkColour: Color,
        mentionColour: Color
    ) -> AttributedString {
        var out = AttributedString()
        for run in runs {
            var part = AttributedString(run.text)
            var intent: InlinePresentationIntent = []
            if run.styles.contains(.bold) { intent.insert(.stronglyEmphasized) }
            if run.styles.contains(.italic) { intent.insert(.emphasized) }
            if run.styles.contains(.inlineCode) { intent.insert(.code) }
            if !intent.isEmpty { part.inlinePresentationIntent = intent }
            if run.styles.contains(.strikethrough) { part.strikethroughStyle = .single }
            if run.styles.contains(.underline) { part.underlineStyle = .single }
            if run.styles.contains(.spoiler) { part.backgroundColor = Palette.fg.opacity(Metrics.Opacity.wash) }
            if run.styles.contains(.mention) { part.foregroundColor = mentionColour }
            if run.styles.contains(.muted) { part.foregroundColor = Palette.muted }
            if let url = run.linkURL {
                part.link = url
                part.foregroundColor = linkColour
            } else if !run.styles.contains(.inlineCode), !run.styles.contains(.muted),
                let detector = linkDetector,
                run.text.contains(".") || run.text.contains("://") || run.text.contains("@")
            {
                for match in detector.matches(in: run.text, range: NSRange(run.text.startIndex..., in: run.text)) {
                    guard let url = match.url, let range = Range(match.range, in: run.text),
                        let start = AttributedString.Index(range.lowerBound, within: part),
                        let end = AttributedString.Index(range.upperBound, within: part)
                    else { continue }
                    part[start..<end].link = url
                    part[start..<end].foregroundColor = linkColour
                }
            }
            out.append(part)
        }
        return out
    }
}
