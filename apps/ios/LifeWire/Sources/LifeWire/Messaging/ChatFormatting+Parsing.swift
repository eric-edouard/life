import Foundation

extension ChatFormatting {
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
