import Foundation
import LifeWire
import SwiftUI

/// Renders chat and draft messages using the room's verified `formatting` contract (`ChatFormatting`), preserving
/// auto-detected URLs, `@mentions`, and visible link destinations on approval drafts.
public struct ChatFormattedText: View {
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
        let supported = Set(formatting ?? [])
        let syntax = ChatFormatting.syntax(forChannel: channel)
        let blocks = supported.isEmpty ? [] : ChatFormatting.parseBlocks(text, syntax: syntax)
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
            Text(
                Self.attributed(
                    text, formatting: formatting, channel: channel, linkColour: linkColour,
                    mentions: mentions, mentionColour: mentionColour,
                    showLinkDestinations: showLinkDestinations
                )
            )
            .tint(linkColour)
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                    blockView(block, supported: supported)
                }
            }
            .tint(linkColour)
        }
    }

    @ViewBuilder
    private func blockView(_ block: ChatFormatting.BlockNode, supported: Set<String>) -> some View {
        switch block {
        case .paragraph(let lines):
            Text(
                Self.renderLines(
                    lines, supported: supported, linkColour: linkColour,
                    mentions: mentions, mentionColour: mentionColour,
                    showLinkDestinations: showLinkDestinations
                ))
        case .heading(_, let children):
            let bolded: [ChatFormatting.InlineNode] =
                supported.contains("headers") || supported.contains("bold") ? [.bold(children)] : children
            Text(
                Self.renderLines(
                    [bolded], supported: supported, linkColour: linkColour,
                    mentions: mentions, mentionColour: mentionColour,
                    showLinkDestinations: showLinkDestinations
                ))
        case .codeBlock(_, let code):
            if supported.contains("code_block") {
                Text(verbatim: code)
                    .font(.system(.footnote, design: .monospaced))
                    .padding(.horizontal, Metrics.Spacing.s)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(ink.opacity(Metrics.Opacity.wash), in: .rect(cornerRadius: Metrics.Radius.control))
            } else {
                Text(verbatim: code)
            }
        case .blockquote(let lines):
            let content = Text(
                Self.renderLines(
                    lines, supported: supported, linkColour: linkColour,
                    mentions: mentions, mentionColour: mentionColour,
                    showLinkDestinations: showLinkDestinations
                ))
            if supported.contains("blockquote") {
                content
                    .padding(.leading, Metrics.Spacing.s)
                    .overlay(alignment: .leading) {
                        ink.opacity(Metrics.Opacity.dim).frame(width: Metrics.Stroke.quoteBar)
                    }
            } else {
                content
            }
        case .list(let ordered, let start, let items):
            let isRich = ordered ? supported.contains("ordered_list") : supported.contains("unordered_list")
            VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
                ForEach(Array(items.enumerated()), id: \.offset) { idx, item in
                    let prefix = ordered ? "\(item.marker > 0 ? item.marker : start + idx)." : (isRich ? "•" : "-")
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                        Text(prefix).foregroundStyle(ink.opacity(Metrics.Opacity.dim + Metrics.Opacity.faded))
                        Text(
                            Self.renderLines(
                                [item.children], supported: supported, linkColour: linkColour,
                                mentions: mentions, mentionColour: mentionColour,
                                showLinkDestinations: showLinkDestinations
                            ))
                    }
                }
            }
        case .table(let headers, let rows):
            let head = headers.map(ChatFormatting.plainOfInlines)
            VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    let line = row.enumerated().compactMap { idx, cell -> String? in
                        let val = ChatFormatting.plainOfInlines(cell)
                        guard !val.isEmpty else { return nil }
                        return idx < head.count && !head[idx].isEmpty ? "\(head[idx]): \(val)" : val
                    }.joined(separator: " · ")
                    if !line.isEmpty { Text(line) }
                }
            }
        }
    }

    // MARK: - Cached AttributedString builder

    private final class CachedAttributed: NSObject {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private static let linkDetector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    private static let cache: NSCache<NSString, CachedAttributed> = {
        let cache = NSCache<NSString, CachedAttributed>()
        cache.countLimit = 600
        return cache
    }()

    /// Builds a single `AttributedString` for inline or compact contexts (`TextBubble`, `DraftWords`).
    public static func attributed(
        _ text: String,
        formatting: [String]?,
        channel: String?,
        linkColour: Color,
        mentions: [RequestForOwner.Draft.Mention] = [],
        mentionColour: Color = Palette.ai,
        showLinkDestinations: Bool = false
    ) -> AttributedString {
        let supported = Set(formatting ?? [])
        let syntax = ChatFormatting.syntax(forChannel: channel)
        let profileKey =
            "\(syntax.rawValue)|\(supported.sorted().joined(separator: ","))|\(showLinkDestinations ? "1" : "0")|\(text)"
        let canCache = mentions.isEmpty
        if canCache, let cached = cache.object(forKey: profileKey as NSString) {
            return cached.value
        }

        let result: AttributedString
        if supported.isEmpty {
            result = plainAttributed(
                text, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour
            )
        } else {
            let blocks = ChatFormatting.parseBlocks(text, syntax: syntax)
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
            result =
                text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || !String(out.characters).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? out
                : plainAttributed(text, linkColour: linkColour, mentions: mentions, mentionColour: mentionColour)
        }

        if canCache {
            cache.setObject(CachedAttributed(result), forKey: profileKey as NSString)
        }
        return result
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
                if showLinkDestinations {
                    let label = ChatFormatting.plainOfInlines(children).trimmingCharacters(in: .whitespaces)
                    let host = url.host ?? href
                    if label != href && label != host && !label.contains(host) {
                        var suffix = AttributedString(" (\(host))")
                        suffix.foregroundColor = Palette.muted
                        part.append(suffix)
                    }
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
