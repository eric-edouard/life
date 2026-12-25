package com.ericedouard.life.ui

/**
 * Splits a live-streaming Markdown buffer into immutable `settled` block chunks (which can be parsed and memoized once)
 * and the single `active` tail chunk still receiving tokens. Port of iOS `ContextMarkdown/StreamingMarkdown.swift`.
 */
fun splitStreamingBlocks(markdown: String): Pair<List<String>, String> {
    if (markdown.isEmpty()) return emptyList<String>() to ""
    val lines = markdown.split('\n')
    val settled = mutableListOf<String>()
    val current = mutableListOf<String>()
    var fence: Pair<Char, Int>? = null

    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val open = fence
        if (open != null) {
            current += line
            if (isClosingFence(line, open.first, open.second)) fence = null
            i++
            continue
        }
        val opening = openingFence(line)
        if (opening != null) {
            fence = opening
            current += line
            i++
            continue
        }

        if (!isBlankLine(line)) {
            current += line
            i++
            continue
        }

        if (current.isEmpty()) {
            i++
            continue
        }

        var next = i + 1
        while (next < lines.size && isBlankLine(lines[next])) next++

        if (next >= lines.size) {
            current.addAll(lines.subList(i, lines.size))
            break
        }

        if (shouldKeepTogether(current, lines[next])) {
            current.addAll(lines.subList(i, next))
            i = next
            continue
        }

        settled += current.joinToString("\n")
        current.clear()
        i = next
    }

    return settled to current.joinToString("\n")
}

/**
 * Patches incomplete Markdown syntax at the tail of a live-streaming block so `Markdown.blocks` renders formatted text
 * immediately without flashing raw delimiters, dangling headings, unclosed code fences, or partial link URLs.
 */
fun healStreamingTail(markdown: String): String {
    if (markdown.isEmpty()) return markdown

    healUnclosedFence(markdown)?.let { return it }

    var text = stripDanglingHeadingLine(markdown)
    if (text.isEmpty()) return ""

    text = healIncompleteLink(text)

    val (afterCode, endedInCode) = healInlineCode(text)
    if (endedInCode) return afterCode

    return healInlineEmphasis(afterCode)
}

/** Parses a live-streaming tail chunk by healing incomplete syntax first. */
fun streamingBlocks(markdown: String): List<MarkdownBlock> {
    val healed = healStreamingTail(markdown)
    if (healed.isBlank()) return emptyList()
    return Markdown.blocks(healed)
}

private fun isBlankLine(line: String): Boolean = line.all { it == ' ' || it == '\t' || it == '\r' }

private fun openingFence(line: String): Pair<Char, Int>? {
    var idx = 0
    var spaces = 0
    while (idx < line.length && line[idx] == ' ' && spaces < 3) {
        spaces++
        idx++
    }
    if (idx >= line.length) return null
    val ch = line[idx]
    if (ch != '`' && ch != '~') return null
    var count = 0
    while (idx < line.length && line[idx] == ch) {
        count++
        idx++
    }
    if (count < 3) return null
    if (ch == '`' && '`' in line.substring(idx)) return null
    return ch to count
}

private fun isClosingFence(line: String, ch: Char, minCount: Int): Boolean {
    var idx = 0
    var spaces = 0
    while (idx < line.length && line[idx] == ' ' && spaces < 3) {
        spaces++
        idx++
    }
    var count = 0
    while (idx < line.length && line[idx] == ch) {
        count++
        idx++
    }
    if (count < minCount) return false
    return isBlankLine(line.substring(idx))
}

private fun shouldKeepTogether(previous: List<String>, nextLine: String): Boolean {
    if (nextLine.startsWith("  ") || nextLine.startsWith("\t")) return true
    val trimmedNext = nextLine.dropWhile { it == ' ' }
    val first = previous.firstOrNull()?.dropWhile { it == ' ' }
    if (first != null && first.startsWith(">")) {
        if (trimmedNext.startsWith(">") || trimmedNext.startsWith("*") || trimmedNext.startsWith("_")) return true
    }
    val last = previous.lastOrNull()
    if (last != null && isListItemLine(last) && isListItemLine(nextLine)) return true
    return false
}

private fun isListItemLine(line: String): Boolean {
    val trimmed = line.dropWhile { it == ' ' || it == '\t' }
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("+ ")) return true
    var idx = 0
    while (idx < trimmed.length && trimmed[idx] in '0'..'9') idx++
    if (idx == 0 || idx + 1 >= trimmed.length) return false
    return (trimmed[idx] == '.' || trimmed[idx] == ')') && trimmed[idx + 1] == ' '
}

private fun healUnclosedFence(markdown: String): String? {
    val lines = markdown.split('\n')
    var openChar: Char? = null
    var openCount = 0
    var startLine = -1
    for ((idx, line) in lines.withIndex()) {
        val ch = openChar
        if (ch != null) {
            if (isClosingFence(line, ch, openCount)) openChar = null
        } else {
            val opening = openingFence(line)
            if (opening != null) {
                openChar = opening.first
                openCount = opening.second
                startLine = idx
            }
        }
    }
    val ch = openChar ?: return null
    if (startLine == lines.lastIndex) return lines.dropLast(1).joinToString("\n")
    return markdown + "\n" + ch.toString().repeat(openCount)
}

private fun stripDanglingHeadingLine(markdown: String): String {
    val lastNewline = markdown.lastIndexOf('\n')
    val lastLine = if (lastNewline >= 0) markdown.substring(lastNewline + 1) else markdown
    val trimmed = lastLine.trim { it == ' ' || it == '\t' || it == '\r' }
    if (trimmed.isEmpty() || trimmed.length > 6 || !trimmed.all { it == '#' }) return markdown
    return if (lastNewline >= 0) markdown.substring(0, lastNewline) else ""
}

private fun healIncompleteLink(text: String): String {
    val n = text.length
    var i = 0
    var inCodeTicks: Int? = null

    while (i < n) {
        val ch = text[i]
        if (ch == '\\' && inCodeTicks == null && i + 1 < n) {
            i += 2
            continue
        }
        if (ch == '`') {
            var count = 0
            while (i < n && text[i] == '`') {
                count++
                i++
            }
            inCodeTicks = when (inCodeTicks) {
                null -> count
                count -> null
                else -> inCodeTicks
            }
            continue
        }
        if (inCodeTicks != null) {
            i++
            continue
        }
        if (ch == '[') {
            var j = i + 1
            var foundClose = false
            while (j < n) {
                if (text[j] == '\\' && j + 1 < n) {
                    j += 2
                    continue
                }
                if (text[j] == ']') {
                    foundClose = true
                    break
                }
                j++
            }
            if (foundClose && j + 1 < n && text[j + 1] == '(') {
                var k = j + 2
                var depth = 1
                while (k < n && depth > 0) {
                    if (text[k] == '\\' && k + 1 < n) {
                        k += 2
                        continue
                    }
                    if (text[k] == '(') depth++ else if (text[k] == ')') depth--
                    k++
                }
                if (depth > 0) {
                    val partialUrl = text.substring(j + 2)
                    val isLifeScheme = partialUrl.startsWith("life:") || (partialUrl.isNotEmpty() && "life:".startsWith(partialUrl))
                    val placeholder = if (isLifeScheme) "life:streaming" else "https://streaming.invalid"
                    val prefixEnd = if (i > 0 && text[i - 1] == '!') i - 1 else i
                    return text.substring(0, prefixEnd) + text.substring(i, j + 1) + "(" + placeholder + ")"
                }
                i = k
                continue
            }
        }
        i++
    }
    return text
}

private fun healInlineCode(text: String): Pair<String, Boolean> {
    val n = text.length
    var i = 0
    var openCount: Int? = null
    var openStart = -1

    while (i < n) {
        if (text[i] == '\\' && openCount == null && i + 1 < n) {
            i += 2
            continue
        }
        if (text[i] == '`') {
            val start = i
            var count = 0
            while (i < n && text[i] == '`') {
                count++
                i++
            }
            if (openCount == null) {
                openCount = count
                openStart = start
            } else if (openCount == count) {
                openCount = null
                openStart = -1
            }
            continue
        }
        i++
    }

    val count = openCount ?: return text to false
    if (openStart + count == n) return text.substring(0, openStart) to true
    return (text + "`".repeat(count)) to true
}

private data class EmphasisEntry(val token: String, val end: Int)

private fun healInlineEmphasis(text: String): String {
    val n = text.length
    val stack = mutableListOf<EmphasisEntry>()
    var i = 0
    var inCodeTicks: Int? = null

    while (i < n) {
        val ch = text[i]
        if (ch == '\\' && inCodeTicks == null && i + 1 < n) {
            i += 2
            continue
        }
        if (ch == '`') {
            var count = 0
            while (i < n && text[i] == '`') {
                count++
                i++
            }
            inCodeTicks = when (inCodeTicks) {
                null -> count
                count -> null
                else -> inCodeTicks
            }
            continue
        }
        if (inCodeTicks != null) {
            i++
            continue
        }
        // Skip link destinations `(...)` right after `]` so `_` or `*` inside URLs aren't treated as emphasis.
        if (ch == ']' && i + 1 < n && text[i + 1] == '(') {
            var k = i + 2
            var depth = 1
            while (k < n && depth > 0) {
                if (text[k] == '\\' && k + 1 < n) {
                    k += 2
                    continue
                }
                if (text[k] == '(') depth++ else if (text[k] == ')') depth--
                k++
            }
            i = k
            continue
        }
        // Skip bullet list marker `* ` at start of line.
        if (ch == '*' && i + 1 < n && text[i + 1] == ' ') {
            var lineStart = i
            while (lineStart > 0 && text[lineStart - 1] != '\n') lineStart--
            if (text.substring(lineStart, i).all { it == ' ' || it == '\t' }) {
                i += 2
                continue
            }
        }

        if (ch == '*' || ch == '~' || ch == '_') {
            val start = i
            while (i < n && text[i] == ch) i++
            val count = i - start
            val token = when {
                ch == '*' && count == 3 -> "***"
                ch == '*' && count == 2 -> "**"
                ch == '*' && count == 1 -> "*"
                ch == '~' && count == 2 -> "~~"
                ch == '_' && count == 2 -> "__"
                else -> null
            } ?: continue

            val prevIsWord = start > 0 && text[start - 1].isLetterOrDigit()
            val nextIsWord = i < n && text[i].isLetterOrDigit()
            if (ch == '_' && prevIsWord && nextIsWord) continue
            if (token == "*" &&
                (start == 0 || text[start - 1].isWhitespace()) &&
                (i < n && text[i].isWhitespace())
            ) {
                continue
            }

            val matchIdx = stack.indexOfLast { it.token == token }
            if (matchIdx >= 0) {
                stack.removeAt(matchIdx)
            } else {
                stack += EmphasisEntry(token, i)
            }
            continue
        }

        i++
    }

    if (stack.isEmpty()) return text

    var result = text
    while (stack.isNotEmpty() && stack.last().end == n && result.endsWith(stack.last().token)) {
        val last = stack.removeAt(stack.lastIndex)
        result = result.dropLast(last.token.length)
    }
    for (entry in stack.asReversed()) {
        result += entry.token
    }
    return result
}
