import Foundation

extension AnswerPart {
    /// What a notification keeps of an answer, in UTF-8 bytes. iOS stores it with the notification.
    static let keptBytes = 8_000
    /// Ends an answer cut to fit.
    static let restIsInLife = "The rest is in Life."

    /// `answer` as its notification keeps it, to draw it with no read of Life: its words and the blocks that read, a
    /// visual as its `fallback` words (the notification runs no web page, and one holds 64 KB). Over `keptBytes` it is cut at
    /// a paragraph and says so; a question is always whole, or he would read an answer that asks and not what. Nil when
    /// nothing of it would be drawn.
    public static func kept(of answer: String) -> String? {
        var hasAsked = false
        let pieces: [(text: String, isQuestion: Bool)] = scan(answer).compactMap { piece in
            switch piece {
            case .prose(let text): return (text, false)
            case .fence(let kind, let json, let isClosed):
                guard isClosed || kind != "visual", let block = LifeBlock(kind: kind, json: json) else { return nil }
                if case .visual(let visual) = block { return (visual.fallback, false) }
                if case .questions = block {
                    // Of blocks that ask, the first alone is drawn (`parts`).
                    guard !hasAsked else { return nil }
                    hasAsked = true
                    return fenced(kind, json).map { ($0, true) }
                }
                return fenced(kind, json).map { ($0, false) }
            }
        }
        let whole = pieces.map(\.text).joined(separator: "\n\n")
        guard !whole.isEmpty else { return nil }
        guard whole.utf8.count > keptBytes else { return whole }
        let asked = pieces.filter(\.isQuestion).map(\.text)
        var room = keptBytes - (asked + [restIsInLife]).reduce(0) { $0 + $1.utf8.count + 2 }
        var kept: [String] = []
        var isCut = false
        var hasSaidRest = false
        for piece in pieces {
            if piece.isQuestion {
                if isCut { kept.append(restIsInLife) }
                hasSaidRest = isCut
                kept.append(piece.text)
                continue
            }
            guard !isCut else { continue }
            if piece.text.utf8.count + 2 <= room {
                kept.append(piece.text)
                room -= piece.text.utf8.count + 2
            } else {
                isCut = true
                // A block is never cut: it would no longer read.
                if !piece.text.hasPrefix("```life:"), let part = cut(piece.text, to: room, isFirst: kept.isEmpty) {
                    kept.append(part)
                }
            }
        }
        return (kept + (isCut && !hasSaidRest ? [restIsInLife] : [])).joined(separator: "\n\n")
    }

    private static func fenced(_ kind: String, _ json: Data) -> String? {
        String(bytes: json, encoding: .utf8).map { "```life:\(kind)\n\($0)\n```" }
    }

    /// The paragraphs of `text` that fit `room`; with none before it (`isFirst`), a first one too long is cut at a line,
    /// or at a character. A code block left open is closed, or it would swallow what follows.
    private static func cut(_ text: String, to room: Int, isFirst: Bool) -> String? {
        func fitting(_ separator: String) -> String? {
            var out: String?
            for part in text.components(separatedBy: separator) {
                let next = out.map { $0 + separator + part } ?? part
                guard next.utf8.count + 4 <= room else { break }
                out = next
            }
            return out
        }
        var kept = fitting("\n\n") ?? (isFirst ? fitting("\n") : nil)
        if kept == nil, isFirst, room > 4 {
            var head = ""
            for character in text {
                guard head.utf8.count + String(character).utf8.count + 4 <= room else { break }
                head.append(character)
            }
            kept = head
        }
        guard let kept, !kept.isEmpty else { return nil }
        let fences = kept.split(separator: "\n").filter { $0.drop { $0 == " " }.hasPrefix("```") }.count
        return fences.isMultiple(of: 2) ? kept : kept + "\n```"
    }
}
