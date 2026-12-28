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
    private static let escapable: Set<Character> = [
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

    // MARK: - Block parser

    public static func parseBlocks(_ text: String, syntax: Syntax) -> [BlockNode] {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").split(
            separator: "\n", omittingEmptySubsequences: false
        ).map(String.init)
        var blocks: [BlockNode] = []
        var i = 0

        func isFenceClose(_ line: String, fence: String) -> Bool {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            return trimmed.hasPrefix(fence) && trimmed.allSatisfy { $0 == "`" }
        }

        func fenceOpen(_ line: String) -> (fence: String, language: String)? {
            var count = 0
            for ch in line {
                guard ch == "`" else { break }
                count += 1
            }
            guard count >= 3 else { return nil }
            let rest = String(line.dropFirst(count)).trimmingCharacters(in: .whitespaces)
            guard rest.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "+" || $0 == "-") })
            else { return nil }
            return (String(repeating: "`", count: count), rest)
        }

        func parseHeading(_ line: String) -> (Int, String)? {
            var level = 0
            for ch in line {
                guard ch == "#" else { break }
                level += 1
            }
            guard (1...6).contains(level) else { return nil }
            let afterHashes = line.dropFirst(level)
            guard let first = afterHashes.first, first == " " || first == "\t" else { return nil }
            let raw = afterHashes.drop { $0 == " " || $0 == "\t" }
            var content = String(raw).trimmingCharacters(in: .whitespaces)
            while content.hasSuffix("#") {
                let without = content.dropLast()
                guard without.hasSuffix("#") || without.hasSuffix(" ") || without.hasSuffix("\t") else {
                    break
                }
                content = String(without).trimmingCharacters(in: .whitespaces)
            }
            guard !content.isEmpty else { return nil }
            return (level, content)
        }

        func parseUnordered(_ line: String) -> String? {
            guard line.hasPrefix("- ") || line.hasPrefix("* ") else { return nil }
            let rest = String(line.dropFirst(2))
            return rest.trimmingCharacters(in: .whitespaces).isEmpty ? nil : rest
        }

        func parseOrdered(_ line: String) -> (Int, String)? {
            var digits = ""
            for ch in line {
                guard ch.isASCII && ch.isNumber && digits.count < 2 else {
                    break
                }
                digits.append(ch)
            }
            guard !digits.isEmpty, let num = Int(digits) else { return nil }
            let rest = line.dropFirst(digits.count)
            guard rest.hasPrefix(". ") else { return nil }
            let content = String(rest.dropFirst(2))
            return content.trimmingCharacters(in: .whitespaces).isEmpty ? nil : (num, content)
        }

        func parseQuote(_ line: String) -> String? {
            guard line.hasPrefix(">") else { return nil }
            let after = line.dropFirst(1)
            if after.first == " " { return String(after.dropFirst(1)) }
            return String(after)
        }

        func isTableSeparator(_ line: String) -> Bool {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty, trimmed.contains("-") else { return false }
            let parts = splitTableRow(trimmed)
            guard !parts.isEmpty else { return false }
            return parts.allSatisfy { cell in
                let stripped = cell.trimmingCharacters(in: .whitespaces)
                guard !stripped.isEmpty else { return false }
                var core = stripped
                if core.hasPrefix(":") { core.removeFirst() }
                if core.hasSuffix(":") { core.removeLast() }
                return core.count >= 3 && core.allSatisfy { $0 == "-" }
            }
        }

        func splitTableRow(_ line: String) -> [String] {
            var t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("|") { t.removeFirst() }
            if t.hasSuffix("|") { t.removeLast() }
            return t.split(separator: "|", omittingEmptySubsequences: false).map {
                String($0).trimmingCharacters(in: .whitespaces)
            }
        }

        func isBlockStart(_ idx: Int) -> Bool {
            let line = lines[idx]
            if line.trimmingCharacters(in: .whitespaces).isEmpty { return true }
            if let open = fenceOpen(line) {
                for j in (idx + 1)..<lines.count where isFenceClose(lines[j], fence: open.fence) {
                    return true
                }
                return false
            }
            if parseHeading(line) != nil || parseUnordered(line) != nil || parseOrdered(line) != nil {
                return true
            }
            if let q = parseQuote(line), !q.trimmingCharacters(in: .whitespaces).isEmpty {
                return true
            }
            if line.contains("|"), idx + 1 < lines.count, isTableSeparator(lines[idx + 1]) {
                return true
            }
            return false
        }

        while i < lines.count {
            let line = lines[i]
            if line.trimmingCharacters(in: .whitespaces).isEmpty {
                i += 1
                continue
            }
            if let open = fenceOpen(line) {
                if let closeIdx = ((i + 1)..<lines.count).first(where: { isFenceClose(lines[$0], fence: open.fence) }) {
                    let code = lines[(i + 1)..<closeIdx].joined(separator: "\n")
                    if !code.isEmpty {
                        let raw = lines[i...closeIdx].joined(separator: "\n")
                        blocks.append(.codeBlock(language: open.language, code: code, raw: raw))
                        i = closeIdx + 1
                        continue
                    }
                }
            }
            if let (level, content) = parseHeading(line) {
                blocks.append(.heading(level: level, children: parseInlines(content, syntax: syntax)))
                i += 1
                continue
            }
            if line.contains("|"), i + 1 < lines.count, isTableSeparator(lines[i + 1]) {
                let headerCells = splitTableRow(line)
                var bodyRows: [[String]] = []
                var j = i + 2
                while j < lines.count {
                    let rowLine = lines[j]
                    if rowLine.trimmingCharacters(in: .whitespaces).isEmpty || !rowLine.contains("|") { break }
                    bodyRows.append(splitTableRow(rowLine))
                    j += 1
                }
                if !headerCells.isEmpty && !bodyRows.isEmpty {
                    blocks.append(
                        .table(
                            headers: headerCells.map { parseInlines($0, syntax: syntax) },
                            rows: bodyRows.map { row in row.map { parseInlines($0, syntax: syntax) } }
                        ))
                    i = j
                    continue
                }
            }
            if parseQuote(line) != nil {
                var quoteLines: [String] = []
                var j = i
                while j < lines.count, let q = parseQuote(lines[j]) {
                    quoteLines.append(q)
                    j += 1
                }
                if quoteLines.contains(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) {
                    blocks.append(.blockquote(quoteLines.map { parseInlines($0, syntax: syntax) }))
                    i = j
                    continue
                }
            }
            if parseUnordered(line) != nil {
                var items: [ListItem] = []
                var j = i
                while j < lines.count, let content = parseUnordered(lines[j]) {
                    items.append(ListItem(marker: items.count + 1, children: parseInlines(content, syntax: syntax)))
                    j += 1
                }
                blocks.append(.list(ordered: false, start: 1, items: items))
                i = j
                continue
            }
            if let first = parseOrdered(line) {
                var items: [ListItem] = []
                var j = i
                while j < lines.count, let (num, content) = parseOrdered(lines[j]) {
                    items.append(ListItem(marker: num, children: parseInlines(content, syntax: syntax)))
                    j += 1
                }
                blocks.append(.list(ordered: true, start: first.0, items: items))
                i = j
                continue
            }

            var paraLines: [[InlineNode]] = []
            while i < lines.count {
                let cur = lines[i]
                if !paraLines.isEmpty && isBlockStart(i) { break }
                if cur.trimmingCharacters(in: .whitespaces).isEmpty { break }
                paraLines.append(parseInlines(cur, syntax: syntax))
                i += 1
            }
            blocks.append(.paragraph(paraLines))
        }
        return blocks
    }

    // MARK: - Inline parser

    public static func parseInlines(_ s: String, syntax: Syntax, insideLink: Bool = false) -> [InlineNode] {
        let chars = Array(s)
        let n = chars.count
        var out: [InlineNode] = []
        var i = 0

        func pushText(_ chunk: String) {
            guard !chunk.isEmpty else { return }
            if case .text(let prev) = out.last {
                out[out.count - 1] = .text(prev + chunk)
            } else {
                out.append(.text(chunk))
            }
        }

        func isWordChar(_ ch: Character) -> Bool {
            ch == "_" || ch.isLetter || ch.isNumber
        }

        func wordBoundaryBefore(_ idx: Int) -> Bool {
            idx == 0 || !isWordChar(chars[idx - 1])
        }

        func wordBoundaryAfter(_ end: Int) -> Bool {
            end >= n || !isWordChar(chars[end])
        }

        func urlBoundaryBefore(_ idx: Int) -> Bool {
            idx == 0 || !(chars[idx - 1].isLetter || chars[idx - 1].isNumber)
        }

        func startsWith(_ token: [Character], at idx: Int) -> Bool {
            guard idx + token.count <= n else { return false }
            for k in 0..<token.count where chars[idx + k] != token[k] { return false }
            return true
        }

        func scanRawUrlEnd(from start: Int) -> (end: Int, prefixLen: Int)? {
            guard urlBoundaryBefore(start) else { return nil }
            let ch = chars[start]
            guard ch == "h" || ch == "H" || ch == "w" || ch == "W" else { return nil }
            let remaining = String(chars[start..<min(n, start + 8)]).lowercased()
            let prefixLen: Int? =
                if remaining.hasPrefix("https://") { 8 } else if remaining.hasPrefix("http://") {
                    7
                } else if remaining.hasPrefix("www.") { 4 } else { nil }
            guard let prefixLen else { return nil }
            var j = start + prefixLen
            var depth = 0
            while j < n {
                let c = chars[j]
                if c.isWhitespace || c == "<" || c == ">" { break }
                if c == "(" {
                    depth += 1
                } else if c == ")" {
                    if depth == 0 { break }
                    depth -= 1
                }
                j += 1
            }
            while j > start, ".,;:!?\"']}".contains(chars[j - 1]) { j -= 1 }
            return j > start + prefixLen ? (end: j, prefixLen: prefixLen) : nil
        }

        func findClosingDelim(_ from: Int, _ delim: [Character], wordAfter: Bool) -> Int? {
            let single = delim.count == 1
            func isClosingAt(_ pos: Int) -> Bool {
                startsWith(delim, at: pos) && pos > from && !chars[pos - 1].isWhitespace
                    && (!single || ((pos + 1 >= n || chars[pos + 1] != delim[0]) && chars[pos - 1] != delim[0]))
                    && (!wordAfter || wordBoundaryAfter(pos + delim.count))
            }
            var j = from
            while j <= n - delim.count {
                if chars[j] == "\\", j + 1 < n, escapable.contains(chars[j + 1]) {
                    j += 2
                    continue
                }
                if chars[j] == "`" {
                    var ticks = 1
                    while j + ticks < n && chars[j + ticks] == "`" { ticks += 1 }
                    let needle = Array(repeating: Character("`"), count: ticks)
                    if let close = findSequence(needle, from: j + ticks) {
                        j = close + ticks
                        continue
                    }
                }
                if let url = scanRawUrlEnd(from: j) {
                    let cand = url.end - delim.count
                    if cand >= j + url.prefixLen, isClosingAt(cand) {
                        return cand
                    }
                    j = url.end
                    continue
                }
                if isClosingAt(j) {
                    return j
                }
                j += 1
            }
            return nil
        }

        func findSequence(_ seq: [Character], from: Int) -> Int? {
            guard seq.count > 0, from <= n - seq.count else { return nil }
            var j = from
            while j <= n - seq.count {
                if startsWith(seq, at: j) { return j }
                j += 1
            }
            return nil
        }

        func findMatchingBracket(from openIdx: Int) -> Int? {
            var depth = 0
            var j = openIdx
            while j < n {
                if chars[j] == "\\", j + 1 < n {
                    j += 2
                    continue
                }
                if chars[j] == "`" {
                    var ticks = 1
                    while j + ticks < n && chars[j + ticks] == "`" { ticks += 1 }
                    if let close = findSequence(Array(repeating: Character("`"), count: ticks), from: j + ticks) {
                        j = close + ticks
                        continue
                    }
                }
                if chars[j] == "[" {
                    depth += 1
                } else if chars[j] == "]" {
                    depth -= 1
                    if depth == 0 { return j }
                }
                j += 1
            }
            return nil
        }

        func findBalancedParen(from openIdx: Int) -> Int? {
            var depth = 0
            var j = openIdx
            while j < n {
                if chars[j] == "\\", j + 1 < n {
                    j += 2
                    continue
                }
                if chars[j] == "(" {
                    depth += 1
                } else if chars[j] == ")" {
                    depth -= 1
                    if depth == 0 { return j }
                } else if chars[j].isWhitespace {
                    return nil
                }
                j += 1
            }
            return nil
        }

        let openU = Array("<u>")
        let closeU = Array("</u>")
        let dblPipe: [Character] = ["|", "|"]
        let dblStar: [Character] = ["*", "*"]
        let dblUnder: [Character] = ["_", "_"]
        let dblTilde: [Character] = ["~", "~"]

        while i < n {
            let ch = chars[i]

            if ch == "\\", i + 1 < n, escapable.contains(chars[i + 1]) {
                pushText(String(chars[i + 1]))
                i += 2
                continue
            }

            // Bare raw URL (http://, https://, www.) consumed atomically so delimiters inside URLs stay literal
            if let url = scanRawUrlEnd(from: i) {
                pushText(String(chars[i..<url.end]))
                i = url.end
                continue
            }

            if ch == "`" {
                var ticks = 1
                while i + ticks < n && chars[i + ticks] == "`" { ticks += 1 }
                if let close = findSequence(Array(repeating: Character("`"), count: ticks), from: i + ticks),
                    close > i + ticks
                {
                    var code = String(chars[(i + ticks)..<close])
                    if code.count >= 2 && code.hasPrefix(" ") && code.hasSuffix(" ")
                        && !code.trimmingCharacters(in: .whitespaces).isEmpty
                    {
                        code = String(code.dropFirst().dropLast())
                    }
                    if !code.isEmpty {
                        out.append(.inlineCode(code, raw: String(chars[i..<(close + ticks)])))
                        i = close + ticks
                        continue
                    }
                }
            }

            if startsWith(openU, at: i), let close = findSequence(closeU, from: i + 3), close > i + 3 {
                let inner = String(chars[(i + 3)..<close])
                if !inner.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    out.append(.underline(parseInlines(inner, syntax: syntax, insideLink: insideLink)))
                    i = close + 4
                    continue
                }
            }

            if ch == "!", i + 1 < n, chars[i + 1] == "[",
                let closeBracket = findMatchingBracket(from: i + 1),
                closeBracket > i + 1, closeBracket + 1 < n, chars[closeBracket + 1] == "(",
                let closeParen = findBalancedParen(from: closeBracket + 1),
                closeParen > closeBracket + 2
            {
                let alt = String(chars[(i + 2)..<closeBracket]).trimmingCharacters(in: .whitespaces)
                let href = String(chars[(closeBracket + 2)..<closeParen]).trimmingCharacters(in: .whitespaces)
                out.append(
                    .image(
                        alt: alt, href: href, safe: isSafeOutboundURL(href),
                        raw: String(chars[i...closeParen])
                    ))
                i = closeParen + 1
                continue
            }

            if ch == "[",
                let closeBracket = findMatchingBracket(from: i),
                closeBracket > i + 1, closeBracket + 1 < n, chars[closeBracket + 1] == "(",
                let closeParen = findBalancedParen(from: closeBracket + 1),
                closeParen > closeBracket + 2
            {
                let rawLabel = String(chars[(i + 1)..<closeBracket])
                let href = String(chars[(closeBracket + 2)..<closeParen]).trimmingCharacters(in: .whitespaces)
                let children = parseInlines(rawLabel, syntax: syntax, insideLink: true)
                let labelPlain = plainOfInlines(children).trimmingCharacters(in: .whitespaces)
                if !labelPlain.isEmpty && !href.isEmpty {
                    if insideLink {
                        out.append(contentsOf: children)
                    } else {
                        let safe = isSafeOutboundURL(href)
                        out.append(
                            .link(
                                children: children, href: href, safe: safe,
                                misleading: safe && isMisleadingLinkLabel(labelPlain, href: href),
                                raw: String(chars[i...closeParen])
                            ))
                    }
                    i = closeParen + 1
                    continue
                }
            }

            if startsWith(dblPipe, at: i), i + 2 < n, !chars[i + 2].isWhitespace,
                let close = findClosingDelim(i + 2, dblPipe, wordAfter: false), close > i + 2
            {
                let inner = String(chars[(i + 2)..<close])
                if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(.spoiler(parseInlines(inner, syntax: syntax, insideLink: insideLink)))
                    i = close + 2
                    continue
                }
            }

            if startsWith(dblStar, at: i), i + 2 < n, !chars[i + 2].isWhitespace,
                let close = findClosingDelim(i + 2, dblStar, wordAfter: false), close > i + 2
            {
                let inner = String(chars[(i + 2)..<close])
                if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(.bold(parseInlines(inner, syntax: syntax, insideLink: insideLink), delim: "**"))
                    i = close + 2
                    continue
                }
            }

            if syntax == .markdown, startsWith(dblUnder, at: i), wordBoundaryBefore(i),
                i + 2 < n, !chars[i + 2].isWhitespace,
                let close = findClosingDelim(i + 2, dblUnder, wordAfter: true), close > i + 2
            {
                let inner = String(chars[(i + 2)..<close])
                if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(.bold(parseInlines(inner, syntax: syntax, insideLink: insideLink), delim: "__"))
                    i = close + 2
                    continue
                }
            }

            if startsWith(dblTilde, at: i), i + 2 < n, !chars[i + 2].isWhitespace,
                let close = findClosingDelim(i + 2, dblTilde, wordAfter: false), close > i + 2
            {
                let inner = String(chars[(i + 2)..<close])
                if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(.strikethrough(parseInlines(inner, syntax: syntax, insideLink: insideLink), delim: "~~"))
                    i = close + 2
                    continue
                }
            }

            if syntax == .whatsapp, ch == "~", (i + 1 >= n || chars[i + 1] != "~"),
                wordBoundaryBefore(i), i + 1 < n, !chars[i + 1].isWhitespace,
                let close = findClosingDelim(i + 1, ["~"], wordAfter: true), close > i + 1
            {
                let inner = String(chars[(i + 1)..<close])
                if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(.strikethrough(parseInlines(inner, syntax: syntax, insideLink: insideLink), delim: "~"))
                    i = close + 1
                    continue
                }
            }

            if ch == "*", (i + 1 >= n || chars[i + 1] != "*"),
                (syntax == .markdown || wordBoundaryBefore(i)),
                i + 1 < n, !chars[i + 1].isWhitespace,
                let close = findClosingDelim(i + 1, ["*"], wordAfter: syntax == .whatsapp), close > i + 1
            {
                let inner = String(chars[(i + 1)..<close])
                if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                    let children = parseInlines(inner, syntax: syntax, insideLink: insideLink)
                    out.append(syntax == .whatsapp ? .bold(children, delim: "*") : .italic(children, delim: "*"))
                    i = close + 1
                    continue
                }
            }

            if ch == "_", (i + 1 >= n || chars[i + 1] != "_"),
                wordBoundaryBefore(i), i + 1 < n, !chars[i + 1].isWhitespace,
                let close = findClosingDelim(i + 1, ["_"], wordAfter: true), close > i + 1
            {
                let inner = String(chars[(i + 1)..<close])
                if !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                    out.append(.italic(parseInlines(inner, syntax: syntax, insideLink: insideLink), delim: "_"))
                    i = close + 1
                    continue
                }
            }

            pushText(String(ch))
            i += 1
        }
        return out
    }
}
