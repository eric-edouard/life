package com.ericedouard.life.voice

/**
 * Parses raw model-facing recording transcript text returned by `fetch`
 * (e.g. `Conversation <uuid>: 1-200 of 1375\n19:28 person:ana: Hi`) into clean per-turn lines (#3481).
 */
object RecordingTranscriptFormat {
    data class TurnLine(
        val time: String?,
        val speaker: String?,
        val text: String,
    )

    fun turns(raw: String): List<TurnLine> {
        val lines = raw.lines().map { it.trim() }.filter { it.isNotEmpty() }
        val out = mutableListOf<TurnLine>()
        lines.forEachIndexed { idx, line ->
            if (idx == 0 && isModelHeader(line)) return@forEachIndexed
            if (line.startsWith("(more:") && line.endsWith(")")) return@forEachIndexed
            out += parseTurnLine(line) ?: TurnLine(time = null, speaker = null, text = line)
        }
        return out
    }

    fun displaySpeaker(token: String): String {
        val trimmed = token.trim()
        if (trimmed == "person:me" || trimmed == "me") return "You"
        if (trimmed.startsWith("person:")) {
            val bare = trimmed.removePrefix("person:")
            val cleaned = if (bare.startsWith("inf_")) bare.removePrefix("inf_") else bare
            return humanizeSlug(cleaned)
        }
        if (trimmed.startsWith("unknown:")) {
            val bare = trimmed.removePrefix("unknown:")
            if (bare.lowercase().startsWith("speaker")) return "Someone"
            return bare.ifEmpty { "Someone" }
        }
        return trimmed
    }

    private fun isModelHeader(line: String): Boolean =
        line.startsWith("Conversation ") || (line.contains("(unit_") && line.contains(":"))

    private fun parseTurnLine(line: String): TurnLine? {
        var rest = line
        var timePart: String? = null
        val firstSpace = rest.indexOf(' ')
        if (firstSpace > 0) {
            val first = rest.substring(0, firstSpace)
            if (isTimeToken(first)) {
                timePart = first
                rest = rest.substring(firstSpace + 1).trimStart()
            } else if (isDateToken(first)) {
                val afterDate = rest.substring(firstSpace + 1).trimStart()
                val nextSpace = afterDate.indexOf(' ')
                if (nextSpace > 0 && isTimeToken(afterDate.substring(0, nextSpace))) {
                    timePart = "$first ${afterDate.substring(0, nextSpace)}"
                    rest = afterDate.substring(nextSpace + 1).trimStart()
                }
            }
        }
        val sep = rest.indexOf(": ")
        if (sep <= 0) return null
        val rawSpeaker = rest.substring(0, sep)
        val words = rest.substring(sep + 2).trim()
        if (rawSpeaker.isEmpty() || words.isEmpty()) return null
        return TurnLine(time = timePart, speaker = displaySpeaker(rawSpeaker), text = words)
    }

    private fun isTimeToken(s: String): Boolean =
        s.length == 5 && s[2] == ':' && s[0].isDigit() && s[1].isDigit() && s[3].isDigit() && s[4].isDigit()

    private fun isDateToken(s: String): Boolean =
        s.length == 10 && s[4] == '-' && s[7] == '-' &&
            s.substring(0, 4).all { it.isDigit() } &&
            s.substring(5, 7).all { it.isDigit() } &&
            s.substring(8, 10).all { it.isDigit() }

    private fun humanizeSlug(slug: String): String {
        val words = slug
            .replace('-', ' ')
            .replace('_', ' ')
            .split(' ')
            .filter { it.isNotEmpty() }
            .map { part -> part.replaceFirstChar { it.uppercase() } }
        return if (words.isEmpty()) "Someone" else words.joinToString(" ")
    }
}
