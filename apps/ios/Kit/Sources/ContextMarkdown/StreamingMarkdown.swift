import Foundation

extension ContextMarkdown {
    /// Splits a live-streaming Markdown buffer into immutable `settled` block chunks (which never change again and can
    /// be parsed and cached once) and the single `active` tail chunk still receiving tokens.
    public static func splitStreamingBlocks(_ markdown: String) -> (settled: [String], active: String) {
        guard !markdown.isEmpty else { return ([], "") }
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var settled: [String] = []
        var current: [String] = []
        var fence: (char: Character, count: Int)?

        var i = 0
        while i < lines.count {
            let line = lines[i]
            if let open = fence {
                current.append(line)
                if isClosingFence(line, char: open.char, minCount: open.count) {
                    fence = nil
                }
                i += 1
                continue
            }
            if let opening = openingFence(line) {
                fence = opening
                current.append(line)
                i += 1
                continue
            }

            let isBlank = line.allSatisfy { $0 == " " || $0 == "\t" || $0 == "\r" }
            if !isBlank {
                current.append(line)
                i += 1
                continue
            }

            // Skip leading blank lines before any content in the current chunk.
            guard !current.isEmpty else {
                i += 1
                continue
            }

            // Look ahead past consecutive blank lines to decide whether the current block is settled.
            var next = i + 1
            while next < lines.count, lines[next].allSatisfy({ $0 == " " || $0 == "\t" || $0 == "\r" }) {
                next += 1
            }

            // Trailing blank lines at the end of the stream stay in `active` until new content follows.
            guard next < lines.count else {
                current.append(contentsOf: lines[i...])
                break
            }

            let nextLine = lines[next]
            if shouldKeepTogether(previous: current, nextLine: nextLine) {
                current.append(contentsOf: lines[i..<next])
                i = next
                continue
            }

            settled.append(current.joined(separator: "\n"))
            current.removeAll(keepingCapacity: true)
            i = next
        }

        let active = current.joined(separator: "\n")
        return (settled, active)
    }

    /// Patches incomplete Markdown syntax at the tail of a live-streaming block so `blocks(_:)` renders formatted text
    /// immediately without flashing raw `**`, `` ` ``, `###`, open code fences, or `[label](life:...` URLs.
    public static func healStreamingTail(_ markdown: String) -> String {
        guard !markdown.isEmpty else { return markdown }

        // 1. Unclosed fenced code block: close it cleanly (or hide a bare opening fence line with no newline yet).
        if let healedCode = healUnclosedFence(markdown) {
            return healedCode
        }

        // 2. Hide a dangling bare heading prefix (`#`, `##`, `###`) on the last line before its words arrive.
        var text = stripDanglingHeadingLine(markdown)
        guard !text.isEmpty else { return "" }

        // 3. Heal an incomplete trailing link/image `[label](url...` so the URL never flashes as raw text.
        text = healIncompleteLink(text)

        // 4. Heal unclosed inline code backticks or strip a bare trailing backtick.
        let (afterCode, endedInCode) = healInlineCode(text)
        text = afterCode
        if endedInCode { return text }

        // 5. Heal unclosed emphasis / strikethrough delimiters on the active tail.
        return healInlineEmphasis(text)
    }

    /// Parses a live-streaming tail chunk by healing incomplete syntax first.
    public static func streamingBlocks(_ markdown: String) -> [ContextBlock] {
        let healed = healStreamingTail(markdown)
        guard !healed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        return blocks(healed)
    }

    // MARK: - Block Splitting Helpers

    private static func openingFence(_ line: String) -> (char: Character, count: Int)? {
        var idx = line.startIndex
        var spaces = 0
        while idx < line.endIndex, line[idx] == " ", spaces < 3 {
            spaces += 1
            idx = line.index(after: idx)
        }
        guard idx < line.endIndex else { return nil }
        let ch = line[idx]
        guard ch == "`" || ch == "~" else { return nil }
        var count = 0
        while idx < line.endIndex, line[idx] == ch {
            count += 1
            idx = line.index(after: idx)
        }
        guard count >= 3 else { return nil }
        if ch == "`", line[idx...].contains("`") { return nil }
        return (ch, count)
    }

    private static func isClosingFence(_ line: String, char: Character, minCount: Int) -> Bool {
        var idx = line.startIndex
        var spaces = 0
        while idx < line.endIndex, line[idx] == " ", spaces < 3 {
            spaces += 1
            idx = line.index(after: idx)
        }
        var count = 0
        while idx < line.endIndex, line[idx] == char {
            count += 1
            idx = line.index(after: idx)
        }
        guard count >= minCount else { return false }
        return line[idx...].allSatisfy { $0 == " " || $0 == "\t" || $0 == "\r" }
    }

    private static func shouldKeepTogether(previous: [String], nextLine: String) -> Bool {
        // Indented continuation (nested list item or multi-paragraph list item).
        if nextLine.hasPrefix("  ") || nextLine.hasPrefix("\t") { return true }
        let trimmedNext = nextLine.drop(while: { $0 == " " })
        // Keep a blockquote attached to a following `>` line or `*source*` attribution line.
        if let first = previous.first?.drop(while: { $0 == " " }), first.hasPrefix(">") {
            if trimmedNext.hasPrefix(">") || trimmedNext.hasPrefix("*") || trimmedNext.hasPrefix("_") {
                return true
            }
        }
        // Keep loose list items together so ordered list markers stay aligned.
        if let last = previous.last, isListItemLine(last), isListItemLine(nextLine) {
            return true
        }
        return false
    }

    private static func isListItemLine(_ line: String) -> Bool {
        let trimmed = line.drop(while: { $0 == " " || $0 == "\t" })
        if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("+ ") { return true }
        var idx = trimmed.startIndex
        var digits = 0
        while idx < trimmed.endIndex, trimmed[idx].isASCII, trimmed[idx].isNumber {
            digits += 1
            idx = trimmed.index(after: idx)
        }
        guard digits > 0, idx < trimmed.endIndex else { return false }
        let punct = trimmed[idx]
        guard punct == "." || punct == ")" else { return false }
        let after = trimmed.index(after: idx)
        return after < trimmed.endIndex && trimmed[after] == " "
    }

    // MARK: - Tail Healing Helpers

    private static func healUnclosedFence(_ markdown: String) -> String? {
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var openFence: (char: Character, count: Int, startLine: Int)?
        for (idx, line) in lines.enumerated() {
            if let open = openFence {
                if isClosingFence(line, char: open.char, minCount: open.count) {
                    openFence = nil
                }
            } else if let opening = openingFence(line) {
                openFence = (opening.char, opening.count, idx)
            }
        }
        guard let open = openFence else { return nil }
        // Still streaming the opening fence line itself (e.g. ```swift) with no body lines yet: hide it.
        if open.startLine == lines.count - 1 {
            return lines.dropLast().joined(separator: "\n")
        }
        let closing = String(repeating: open.char, count: open.count)
        return markdown + "\n" + closing
    }

    private static func stripDanglingHeadingLine(_ markdown: String) -> String {
        let lastNewline = markdown.lastIndex(of: "\n")
        let lastLine = lastNewline.map { markdown[markdown.index(after: $0)...] } ?? markdown[...]
        let trimmed = lastLine.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, trimmed.count <= 6, trimmed.allSatisfy({ $0 == "#" }) else {
            return markdown
        }
        guard let lastNewline else { return "" }
        return String(markdown[..<lastNewline])
    }

    private static func healIncompleteLink(_ text: String) -> String {
        let chars = Array(text)
        let n = chars.count
        var i = 0
        var inCodeTicks: Int?

        while i < n {
            let ch = chars[i]
            if ch == "\\", inCodeTicks == nil, i + 1 < n {
                i += 2
                continue
            }
            if ch == "`" {
                var count = 0
                while i < n, chars[i] == "`" {
                    count += 1
                    i += 1
                }
                if let open = inCodeTicks {
                    if open == count { inCodeTicks = nil }
                } else {
                    inCodeTicks = count
                }
                continue
            }
            if inCodeTicks != nil {
                i += 1
                continue
            }
            if ch == "[" {
                // Find matching `]` on the same paragraph (no unescaped `[` nesting).
                var j = i + 1
                var foundClose = false
                while j < n {
                    if chars[j] == "\\", j + 1 < n {
                        j += 2
                        continue
                    }
                    if chars[j] == "]" {
                        foundClose = true
                        break
                    }
                    j += 1
                }
                if foundClose, j + 1 < n, chars[j + 1] == "(" {
                    // Scan destination for matching `)`, respecting balanced parentheses.
                    var k = j + 2
                    var depth = 1
                    while k < n, depth > 0 {
                        if chars[k] == "\\", k + 1 < n {
                            k += 2
                            continue
                        }
                        if chars[k] == "(" { depth += 1 } else if chars[k] == ")" { depth -= 1 }
                        k += 1
                    }
                    if depth > 0 {
                        // Incomplete `[label](partialURL` at the tail: substitute a synthetic valid URL so it
                        // renders styled immediately without flashing the raw URL or brackets.
                        let partialURL = String(chars[(j + 2)..<n])
                        let isLifeScheme =
                            partialURL.hasPrefix("life:")
                            || (!partialURL.isEmpty && "life:".hasPrefix(partialURL))
                        let placeholder = isLifeScheme ? "life:streaming" : "https://streaming.invalid"
                        // If preceded by `!`, drop the `!` too so images render as links identically.
                        let prefixEnd = (i > 0 && chars[i - 1] == "!") ? i - 1 : i
                        let prefix = String(chars[0..<prefixEnd])
                        let label = String(chars[i...j])
                        return prefix + label + "(" + placeholder + ")"
                    }
                    i = k
                    continue
                }
            }
            i += 1
        }
        return text
    }

    private static func healInlineCode(_ text: String) -> (String, Bool) {
        let chars = Array(text)
        let n = chars.count
        var i = 0
        var openTicks: (count: Int, start: Int)?

        while i < n {
            if chars[i] == "\\", openTicks == nil, i + 1 < n {
                i += 2
                continue
            }
            if chars[i] == "`" {
                let start = i
                var count = 0
                while i < n, chars[i] == "`" {
                    count += 1
                    i += 1
                }
                if let open = openTicks {
                    if open.count == count { openTicks = nil }
                } else {
                    openTicks = (count, start)
                }
                continue
            }
            i += 1
        }

        guard let open = openTicks else { return (text, false) }
        // Bare trailing backticks with no code content yet: strip them so raw backticks don't flash.
        if open.start + open.count == n {
            return (String(chars[0..<open.start]), true)
        }
        return (text + String(repeating: "`", count: open.count), true)
    }

    private static func healInlineEmphasis(_ text: String) -> String {
        let chars = Array(text)
        let n = chars.count
        var stack: [(token: String, start: Int, end: Int)] = []
        var i = 0
        var inCodeTicks: Int?

        func isWordChar(_ c: Character) -> Bool { c.isLetter || c.isNumber }

        while i < n {
            let ch = chars[i]
            if ch == "\\", inCodeTicks == nil, i + 1 < n {
                i += 2
                continue
            }
            if ch == "`" {
                var count = 0
                while i < n, chars[i] == "`" {
                    count += 1
                    i += 1
                }
                if let open = inCodeTicks {
                    if open == count { inCodeTicks = nil }
                } else {
                    inCodeTicks = count
                }
                continue
            }
            if inCodeTicks != nil {
                i += 1
                continue
            }
            // Skip link destinations `(...)` right after `]` so `_` or `*` inside URLs aren't treated as emphasis.
            if ch == "]", i + 1 < n, chars[i + 1] == "(" {
                var k = i + 2
                var depth = 1
                while k < n, depth > 0 {
                    if chars[k] == "\\", k + 1 < n {
                        k += 2
                        continue
                    }
                    if chars[k] == "(" { depth += 1 } else if chars[k] == ")" { depth -= 1 }
                    k += 1
                }
                i = k
                continue
            }
            // Skip bullet list marker `* ` at start of line.
            if ch == "*", i + 1 < n, chars[i + 1] == " " {
                var lineStart = i
                while lineStart > 0, chars[lineStart - 1] != "\n" { lineStart -= 1 }
                if chars[lineStart..<i].allSatisfy({ $0 == " " || $0 == "\t" }) {
                    i += 2
                    continue
                }
            }

            if ch == "*" || ch == "~" || ch == "_" {
                let start = i
                while i < n, chars[i] == ch { i += 1 }
                let count = i - start

                let token: String? =
                    switch (ch, count) {
                    case ("*", 3): "***"
                    case ("*", 2): "**"
                    case ("*", 1): "*"
                    case ("~", 2): "~~"
                    case ("_", 2): "__"
                    default: nil
                    }
                guard let token else { continue }

                // Ignore intraword `__` (e.g. `foo__bar`) and standalone `*` surrounded by spaces (`2 * 3`).
                let prevIsWord = start > 0 && isWordChar(chars[start - 1])
                let nextIsWord = i < n && isWordChar(chars[i])
                if ch == "_", prevIsWord && nextIsWord { continue }
                if token == "*",
                    (start == 0 || chars[start - 1].isWhitespace),
                    (i < n && chars[i].isWhitespace)
                {
                    continue
                }

                if let matchIdx = stack.lastIndex(where: { $0.token == token }) {
                    stack.remove(at: matchIdx)
                } else {
                    stack.append((token, start, i))
                }
                continue
            }

            i += 1
        }

        guard !stack.isEmpty else { return text }

        var result = text
        // If the string ends with a dangling opening delimiter that has no content yet, strip it.
        while let last = stack.last, last.end == n, result.hasSuffix(last.token) {
            result.removeLast(last.token.count)
            stack.removeLast()
        }
        // Close any remaining open emphasis delimiters in LIFO order.
        for entry in stack.reversed() {
            result += entry.token
        }
        return result
    }
}
