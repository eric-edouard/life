import Foundation

/// Parses raw model-facing recording transcript text returned by `fetch` (e.g. `Conversation <uuid>: 1-200 of 1375\n19:28 person:ana: Hi`)
/// into clean, human-readable lines for the phone UI (#3481).
public enum RecordingTranscriptFormat {
    public struct TurnLine: Equatable, Sendable {
        public let time: String?
        public let speaker: String?
        public let text: String

        public init(time: String?, speaker: String?, text: String) {
            self.time = time
            self.speaker = speaker
            self.text = text
        }
    }

    /// Parses raw recording `fetch` text into clean per-turn lines, stripping model-only headers
    /// (`Conversation <uuid>: ...`) and CLI pagination hints (`(more: fetch ...)`).
    public static func turns(from raw: String) -> [TurnLine] {
        let lines =
            raw
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        var out: [TurnLine] = []
        for (idx, line) in lines.enumerated() {
            if idx == 0, isModelHeader(line) { continue }
            if line.hasPrefix("(more:"), line.hasSuffix(")") { continue }
            if let parsed = parseTurnLine(line) {
                out.append(parsed)
            } else {
                out.append(TurnLine(time: nil, speaker: nil, text: line))
            }
        }
        return out
    }

    /// Turns a raw speaker token (`person:me`, `person:ana-kerr`, `unknown:speaker_0`) into a plain display label.
    public static func displaySpeaker(_ token: String) -> String {
        let trimmed = token.trimmingCharacters(in: .whitespaces)
        if trimmed == "person:me" || trimmed == "me" { return "You" }
        if trimmed.hasPrefix("person:") {
            let bare = String(trimmed.dropFirst("person:".count))
            let cleaned = bare.hasPrefix("inf_") ? String(bare.dropFirst(4)) : bare
            return humanizeSlug(cleaned)
        }
        if trimmed.hasPrefix("unknown:") {
            let bare = String(trimmed.dropFirst("unknown:".count))
            if bare.lowercased().hasPrefix("speaker") { return "Someone" }
            return bare.isEmpty ? "Someone" : bare
        }
        return trimmed
    }

    private static func isModelHeader(_ line: String) -> Bool {
        if line.hasPrefix("Conversation ") { return true }
        // e.g. `voice 2026-10-10 "Title" (unit_...)`
        if line.contains("(unit_"), line.contains(":") { return true }
        return false
    }

    private static func parseTurnLine(_ line: String) -> TurnLine? {
        // Matches `HH:MM speaker: text` or `YYYY-MM-DD HH:MM speaker: text`
        var rest = line[...]
        var timePart: String?
        if let space = rest.firstIndex(of: " ") {
            let first = rest[..<space]
            if isTimeToken(first) {
                timePart = String(first)
                rest = rest[rest.index(after: space)...].drop(while: { $0 == " " })
            } else if isDateToken(first) {
                let afterDate = rest[rest.index(after: space)...].drop(while: { $0 == " " })
                if let nextSpace = afterDate.firstIndex(of: " "), isTimeToken(afterDate[..<nextSpace]) {
                    timePart = "\(first) \(afterDate[..<nextSpace])"
                    rest = afterDate[afterDate.index(after: nextSpace)...].drop(while: { $0 == " " })
                }
            }
        }
        // Speaker ends at `: ` (note `person:ana: text` has a colon inside the token before `: `).
        guard let sep = rest.range(of: ": ") else { return nil }
        let rawSpeaker = String(rest[..<sep.lowerBound])
        let words = String(rest[sep.upperBound...]).trimmingCharacters(in: .whitespaces)
        guard !rawSpeaker.isEmpty, !words.isEmpty else { return nil }
        return TurnLine(time: timePart, speaker: displaySpeaker(rawSpeaker), text: words)
    }

    private static func isTimeToken(_ s: Substring) -> Bool {
        let parts = s.split(separator: ":")
        return parts.count == 2 && parts[0].count == 2 && parts[1].count == 2
            && parts[0].allSatisfy(\.isNumber) && parts[1].allSatisfy(\.isNumber)
    }

    private static func isDateToken(_ s: Substring) -> Bool {
        let parts = s.split(separator: "-")
        return parts.count == 3 && parts[0].count == 4 && parts[1].count == 2 && parts[2].count == 2
            && parts.allSatisfy { $0.allSatisfy(\.isNumber) }
    }

    private static func humanizeSlug(_ slug: String) -> String {
        let words =
            slug
            .replacingOccurrences(of: "-", with: " ")
            .replacingOccurrences(of: "_", with: " ")
            .split(separator: " ")
            .map { $0.prefix(1).uppercased() + $0.dropFirst() }
        return words.isEmpty ? "Someone" : words.joined(separator: " ")
    }
}
