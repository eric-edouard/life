import Foundation

/// Pure, spec-exact messaging formatter mirroring `apps/server/src/sources/shared/format-message.ts` and Android
/// `ChatFormatting.kt`, verified against `fixtures/messaging-formatting-cases.json`.
public enum ChatFormatting {
    public enum Syntax: String, Sendable, Hashable {
        case markdown
        case whatsapp
    }

    public struct RunStyle: OptionSet, Sendable, Hashable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let bold = RunStyle(rawValue: 1 << 0)
        public static let italic = RunStyle(rawValue: 1 << 1)
        public static let strikethrough = RunStyle(rawValue: 1 << 2)
        public static let underline = RunStyle(rawValue: 1 << 3)
        public static let spoiler = RunStyle(rawValue: 1 << 4)
        public static let inlineCode = RunStyle(rawValue: 1 << 5)
        public static let mention = RunStyle(rawValue: 1 << 6)
        public static let muted = RunStyle(rawValue: 1 << 7)
    }

    public struct StyledRun: Sendable, Equatable {
        public let text: String
        public let styles: RunStyle
        public let linkURL: URL?

        public init(text: String, styles: RunStyle = [], linkURL: URL? = nil) {
            self.text = text
            self.styles = styles
            self.linkURL = linkURL
        }
    }

    public indirect enum InlineNode: Sendable, Equatable {
        case text(String)
        case bold([InlineNode], delim: String)
        case italic([InlineNode], delim: String)
        case strikethrough([InlineNode], delim: String)
        case underline([InlineNode])
        case spoiler([InlineNode])
        case inlineCode(String, raw: String)
        case link(children: [InlineNode], href: String, safe: Bool, misleading: Bool, raw: String)
        case image(alt: String, href: String, safe: Bool, raw: String)
    }

    public struct ListItem: Sendable, Equatable {
        public let marker: Int
        public let children: [InlineNode]
    }

    public enum BlockNode: Sendable, Equatable {
        case paragraph([[InlineNode]])
        case heading(level: Int, children: [InlineNode])
        case codeBlock(language: String, code: String, raw: String)
        case blockquote([[InlineNode]])
        case list(ordered: Bool, start: Int, items: [ListItem])
        case table(headers: [[InlineNode]], rows: [[[InlineNode]]])
    }

    /// Channels whose native wire body uses `*bold*`, `_italic_`, `~strike~` (syntax flavor only, never capabilities).
    private static let whatsappSyntaxChannels: Set<String> = ["whatsapp", "messenger", "instagram"]
    static let escapable: Set<Character> = [
        "*", "_", "~", "`", "[", "]", "(", ")", "|", "\\", "<", ">", "#", "-",
    ]
    private static let safeSchemes: Set<String> = ["http", "https", "mailto"]
    private static let matrixToHosts: Set<String> = ["matrix.to", "www.matrix.to"]
    private static let domainLikeRegex = try? NSRegularExpression(
        pattern:
            "(?:https?://|www\\.)[^\\s)]+|\\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\\.[a-z]{2,24}\\b",
        options: [.caseInsensitive]
    )

    public static func syntax(forChannel channel: String?) -> Syntax {
        guard let channel else { return .markdown }
        return whatsappSyntaxChannels.contains(channel) ? .whatsapp : .markdown
    }

    /// Zero-allocation O(n) UTF-8 byte scan: returns false when `text` cannot possibly contain any formatting syntax,
    /// allowing 120fps scroll paths to skip block/inline AST parsing entirely (including ordinary sentences ending in `.`).
    public static func mayContainFormatting(_ text: String) -> Bool {
        let utf8 = text.utf8
        var idx = utf8.startIndex
        var lineStart = true
        var digits = 0
        while idx < utf8.endIndex {
            let byte = utf8[idx]
            switch byte {
            case 0x2A,  // *
                0x5F,  // _
                0x7E,  // ~
                0x60,  // `
                0x5B,  // [
                0x3C,  // <
                0x3E,  // >
                0x23,  // #
                0x2D,  // -
                0x7C,  // |
                0x5C:  // \
                return true
            case 0x0A:  // \n
                lineStart = true
                digits = 0
            case 0x30...0x39:  // 0-9
                digits = lineStart && digits < 3 ? digits + 1 : 3
            case 0x2E:  // . — only ordered list `1. ` / `12. ` at start of line
                if lineStart && digits >= 1 && digits <= 2 {
                    let next = utf8.index(after: idx)
                    if next < utf8.endIndex, utf8[next] == 0x20 || utf8[next] == 0x09 {
                        return true
                    }
                }
                lineStart = false
                digits = 0
            default:
                lineStart = false
                digits = 0
            }
            idx = utf8.index(after: idx)
        }
        return false
    }

    public static func isSafeOutboundURL(_ href: String) -> Bool {
        let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
            let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(),
            safeSchemes.contains(scheme)
        else { return false }
        if scheme == "mailto" {
            return !(URLComponents(url: url, resolvingAgainstBaseURL: false)?.path ?? url.path).isEmpty
        }
        guard let host = url.host?.lowercased(), !host.isEmpty else { return false }
        return !matrixToHosts.contains(host)
    }

    public static func isMisleadingLinkLabel(_ label: String, href: String) -> Bool {
        let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let targetURL = URL(string: trimmed),
            targetURL.scheme?.lowercased() != "mailto",
            let rawTargetHost = targetURL.host,
            let regex = domainLikeRegex
        else { return false }
        let targetHost = normalizeHost(rawTargetHost)
        let nsRange = NSRange(label.startIndex..., in: label)
        for match in regex.matches(in: label, range: nsRange) {
            guard let range = Range(match.range, in: label) else { continue }
            let candidate = String(label[range])
            let lower = candidate.lowercased()
            let withScheme =
                lower.hasPrefix("http://") || lower.hasPrefix("https://") ? candidate : "https://\(candidate)"
            if let labelHost = URL(string: withScheme)?.host, normalizeHost(labelHost) != targetHost {
                return true
            }
        }
        return false
    }

    private static func normalizeHost(_ host: String) -> String {
        let lower = host.lowercased()
        return lower.hasPrefix("www.") ? String(lower.dropFirst(4)) : lower
    }

    public static func plainText(_ text: String, syntax: Syntax = .markdown) -> String {
        let blocks = parseBlocks(text, syntax: syntax)
        let rendered = renderBlocksPlain(blocks)
        return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !rendered.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? rendered : text
    }

    public static func plainOfInlines(_ nodes: [InlineNode]) -> String {
        nodes.map { node in
            switch node {
            case .text(let s), .inlineCode(let s, _): return s
            case .image(let alt, let href, let safe, _): return imageAsPlain(alt: alt, href: href, safe: safe)
            case .link(let children, let href, let safe, _, _):
                return linkAsPlain(label: plainOfInlines(children), href: href, safe: safe)
            case .bold(let c, _), .italic(let c, _), .strikethrough(let c, _), .underline(let c), .spoiler(let c):
                return plainOfInlines(c)
            }
        }.joined()
    }

    public static func linkAsPlain(label: String, href: String, safe: Bool) -> String {
        guard safe else { return label }
        if let suffix = approvalDestinationSuffix(label: label, href: href) {
            return "\(label)\(suffix)"
        }
        return label
    }

    /// Returns `" (<href>)"` when an approval draft's link label differs from its actual destination URL, or `nil`
    /// when the exact destination is already visible in `label`.
    public static func approvalDestinationSuffix(label: String, href: String) -> String? {
        let clean = href.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let strippedMail = clean.hasPrefix("mailto:") ? String(clean.dropFirst(7)) : clean
        let strippedHttp: String =
            if clean.hasPrefix("https://") { String(clean.dropFirst(8)) } else if clean.hasPrefix("http://") {
                String(clean.dropFirst(7))
            } else { clean }
        if trimmedLabel == clean || trimmedLabel == strippedMail || trimmedLabel == strippedHttp {
            return nil
        }
        return " (\(clean))"
    }

    public static func imageAsPlain(alt: String, href: String, safe: Bool) -> String {
        if !alt.isEmpty && safe { return "\(alt) (\(href))" }
        if !alt.isEmpty { return alt }
        return safe ? href : ""
    }

    // MARK: - Pure Foundation StyledRun renderer (shared by ChatFormattedText and unit tests)

    /// Renders `lines` into flat styled runs honoring `supported`, preserving unsupported inline delimiters literally
    /// so approval previews match delivery byte-for-byte.
    public static func renderStyledRuns(
        lines: [[InlineNode]],
        supported: Set<String>,
        mentions: [RequestForOwner.Draft.Mention] = [],
        showLinkDestinations: Bool = false
    ) -> [StyledRun] {
        var out: [StyledRun] = []
        for (idx, line) in lines.enumerated() {
            if idx > 0 { out.append(StyledRun(text: "\n")) }
            for node in line {
                appendStyledRuns(
                    node, into: &out, inherited: [], linkURL: nil,
                    supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                )
            }
        }
        return out
    }

    /// Flat styled runs for an entire message (used by `ChatFormattedText.attributed` and unit tests).
    public static func renderMessageStyledRuns(
        _ text: String,
        formatting: [String]?,
        channel: String?,
        mentions: [RequestForOwner.Draft.Mention] = [],
        showLinkDestinations: Bool = false
    ) -> [StyledRun] {
        let supported = Set(formatting ?? [])
        if supported.isEmpty || !mayContainFormatting(text) {
            return plainMentionRuns(text, mentions: mentions, inherited: [], linkURL: nil)
        }
        let blocks = parseBlocks(text, syntax: syntax(forChannel: channel))
        var out: [StyledRun] = []
        for (idx, block) in blocks.enumerated() {
            if idx > 0 { out.append(StyledRun(text: "\n\n")) }
            switch block {
            case .paragraph(let lines):
                out.append(
                    contentsOf: renderStyledRuns(
                        lines: lines, supported: supported, mentions: mentions,
                        showLinkDestinations: showLinkDestinations
                    ))
            case .heading(_, let children):
                let wrapped: [InlineNode] =
                    supported.contains("headers") || supported.contains("bold")
                    ? [.bold(children, delim: "**")] : children
                out.append(
                    contentsOf: renderStyledRuns(
                        lines: [wrapped], supported: supported, mentions: mentions,
                        showLinkDestinations: showLinkDestinations
                    ))
            case .codeBlock(_, let code, let raw):
                if supported.contains("code_block") {
                    out.append(StyledRun(text: code, styles: [.inlineCode]))
                } else {
                    out.append(StyledRun(text: raw))
                }
            case .blockquote(let lines):
                for (li, line) in lines.enumerated() {
                    if li > 0 { out.append(StyledRun(text: "\n")) }
                    out.append(StyledRun(text: supported.contains("blockquote") ? "┃ " : "> "))
                    out.append(
                        contentsOf: renderStyledRuns(
                            lines: [line], supported: supported, mentions: mentions,
                            showLinkDestinations: showLinkDestinations
                        ))
                }
            case .list(let ordered, let start, let items):
                let isRich = ordered ? supported.contains("ordered_list") : supported.contains("unordered_list")
                for (ii, item) in items.enumerated() {
                    if ii > 0 { out.append(StyledRun(text: "\n")) }
                    let prefix = ordered ? "\(item.marker > 0 ? item.marker : start + ii). " : (isRich ? "• " : "- ")
                    out.append(StyledRun(text: prefix))
                    out.append(
                        contentsOf: renderStyledRuns(
                            lines: [item.children], supported: supported, mentions: mentions,
                            showLinkDestinations: showLinkDestinations
                        ))
                }
            case .table(let headers, let rows):
                let head = headers.map(plainOfInlines)
                let lines = rows.compactMap { row -> String? in
                    let cols = row.enumerated().compactMap { ci, cell -> String? in
                        let val = plainOfInlines(cell)
                        guard !val.isEmpty else { return nil }
                        return ci < head.count && !head[ci].isEmpty ? "\(head[ci]): \(val)" : val
                    }.joined(separator: " · ")
                    return cols.isEmpty ? nil : cols
                }.joined(separator: "\n")
                out.append(StyledRun(text: lines))
            }
        }
        let joined = out.map(\.text).joined()
        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            return plainMentionRuns(text, mentions: mentions, inherited: [], linkURL: nil)
        }
        return out
    }

    private static func appendStyledRuns(
        _ node: InlineNode,
        into out: inout [StyledRun],
        inherited: RunStyle,
        linkURL: URL?,
        supported: Set<String>,
        mentions: [RequestForOwner.Draft.Mention],
        showLinkDestinations: Bool
    ) {
        switch node {
        case .text(let s):
            out.append(contentsOf: plainMentionRuns(s, mentions: mentions, inherited: inherited, linkURL: linkURL))
        case .inlineCode(let s, let raw):
            if supported.contains("inline_code") {
                out.append(StyledRun(text: s, styles: inherited.union(.inlineCode), linkURL: linkURL))
            } else {
                out.append(StyledRun(text: raw, styles: inherited, linkURL: linkURL))
            }
        case .bold(let children, let delim):
            if supported.contains("bold") {
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited.union(.bold), linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
            } else {
                out.append(StyledRun(text: delim, styles: inherited, linkURL: linkURL))
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited, linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
                out.append(StyledRun(text: delim, styles: inherited, linkURL: linkURL))
            }
        case .italic(let children, let delim):
            if supported.contains("italic") {
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited.union(.italic), linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
            } else {
                out.append(StyledRun(text: delim, styles: inherited, linkURL: linkURL))
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited, linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
                out.append(StyledRun(text: delim, styles: inherited, linkURL: linkURL))
            }
        case .strikethrough(let children, let delim):
            if supported.contains("strikethrough") {
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited.union(.strikethrough), linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
            } else {
                out.append(StyledRun(text: delim, styles: inherited, linkURL: linkURL))
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited, linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
                out.append(StyledRun(text: delim, styles: inherited, linkURL: linkURL))
            }
        case .underline(let children):
            if supported.contains("underline") {
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited.union(.underline), linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
            } else {
                out.append(StyledRun(text: "<u>", styles: inherited, linkURL: linkURL))
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited, linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
                out.append(StyledRun(text: "</u>", styles: inherited, linkURL: linkURL))
            }
        case .spoiler(let children):
            if supported.contains("spoiler") {
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited.union(.spoiler), linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
            } else {
                out.append(StyledRun(text: "||", styles: inherited, linkURL: linkURL))
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited, linkURL: linkURL,
                        supported: supported, mentions: mentions, showLinkDestinations: showLinkDestinations
                    )
                }
                out.append(StyledRun(text: "||", styles: inherited, linkURL: linkURL))
            }
        case .image(let alt, let href, let safe, _):
            out.append(
                StyledRun(text: imageAsPlain(alt: alt, href: href, safe: safe), styles: inherited, linkURL: linkURL))
        case .link(let children, let href, let safe, let misleading, _):
            if supported.contains("inline_link"), safe, !misleading, let url = URL(string: href) {
                for c in children {
                    appendStyledRuns(
                        c, into: &out, inherited: inherited.union(.underline), linkURL: url,
                        supported: supported, mentions: [], showLinkDestinations: showLinkDestinations
                    )
                }
                if showLinkDestinations,
                    let suffix = approvalDestinationSuffix(label: plainOfInlines(children), href: href)
                {
                    out.append(StyledRun(text: suffix, styles: .muted))
                }
            } else {
                let plain = linkAsPlain(label: plainOfInlines(children), href: href, safe: safe)
                out.append(contentsOf: plainMentionRuns(plain, mentions: [], inherited: inherited, linkURL: linkURL))
            }
        }
    }

    private static func plainMentionRuns(
        _ text: String,
        mentions: [RequestForOwner.Draft.Mention],
        inherited: RunStyle,
        linkURL: URL?
    ) -> [StyledRun] {
        guard !mentions.isEmpty else {
            return text.isEmpty ? [] : [StyledRun(text: text, styles: inherited, linkURL: linkURL)]
        }
        return RequestForOwner.Draft.TextRun.runs(in: text, mentions: mentions).map { run in
            StyledRun(
                text: run.text,
                styles: run.isMention ? inherited.union([.mention, .bold]) : inherited,
                linkURL: linkURL
            )
        }
    }

    private static func renderBlocksPlain(_ blocks: [BlockNode]) -> String {
        blocks.map { block in
            switch block {
            case .paragraph(let lines):
                return lines.map(plainOfInlines).joined(separator: "\n")
            case .heading(_, let children):
                return plainOfInlines(children)
            case .codeBlock(_, let code, _):
                return code
            case .blockquote(let lines):
                return lines.map { "> \(plainOfInlines($0))" }.joined(separator: "\n")
            case .list(let ordered, let start, let items):
                return items.enumerated().map { idx, item in
                    let body = plainOfInlines(item.children)
                    return ordered ? "\(item.marker > 0 ? item.marker : start + idx). \(body)" : "- \(body)"
                }.joined(separator: "\n")
            case .table(let headers, let rows):
                let head = headers.map(plainOfInlines)
                return rows.compactMap { row -> String? in
                    let cols = row.enumerated().compactMap { idx, cell -> String? in
                        let val = plainOfInlines(cell)
                        guard !val.isEmpty else { return nil }
                        if idx < head.count, !head[idx].isEmpty {
                            return "\(head[idx]): \(val)"
                        }
                        return val
                    }.joined(separator: " · ")
                    return cols.isEmpty ? nil : cols
                }.joined(separator: "\n")
            }
        }.joined(separator: "\n\n")
    }

}
