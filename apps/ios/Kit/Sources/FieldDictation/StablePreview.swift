import Foundation

/// Stabilizer for accumulated dictation previews (LocalAgreement-2): words are committed once two consecutive
/// hypotheses agree on them, and once committed they never mutate or retract, so earlier text never jumps; the words
/// after them show at once (`shown`).
internal struct StablePreview: Equatable, Sendable {
    private static let trailingPausePunctuation = CharacterSet(charactersIn: ".,;:")

    internal private(set) var committed: [String] = []
    private var previous: [String] = []
    /// Index in `previous` right after the last committed word; tracks hypothesis merges/splits without drifting.
    private var consumed: Int = 0

    internal var text: String { committed.joined(separator: " ") }

    /// What he reads: the committed words, then the newest ones, shown at once and corrected in place until committed.
    internal var shown: String {
        var tail: [String] = Array(previous.dropFirst(consumed))
        if let last = tail.popLast() {
            let cleaned: String = Self.stripTrailingPausePunctuation(last)
            if !cleaned.isEmpty { tail.append(cleaned) }
        }
        return (committed + tail).joined(separator: " ")
    }

    /// Feeds the next accumulated hypothesis and returns the committed preview text.
    @discardableResult
    internal mutating func ingest(_ hypothesis: String) -> String {
        let current: [String] = hypothesis.split(whereSeparator: \.isWhitespace).map(String.init)
        guard !current.isEmpty else { return text }
        guard !previous.isEmpty else {
            previous = current
            return text
        }

        let prevStart: Int = consumed
        let currStart: Int = alignedStart(in: current)
        guard currStart < current.count else {
            // Keep `previous` and `consumed` intact on retractions shorter than our anchor;
            // only advance if `current` actually ends on the last committed anchor word.
            if currStart == current.count, let anchor: String = committed.last,
                let last: String = current.last, Self.spelling(last) == Self.spelling(anchor)
            {
                previous = current
                consumed = currStart
            }
            return text
        }
        guard prevStart < previous.count else {
            previous = current
            consumed = currStart
            return text
        }

        var matched: Int = 0
        while prevStart + matched < previous.count,
            currStart + matched < current.count,
            Self.spelling(previous[prevStart + matched]) == Self.spelling(current[currStart + matched])
        {
            matched += 1
        }
        if matched > 0 {
            var batch: [String] = Array(current[currStart..<(currStart + matched)])
            // A thinking pause can make the recognizer append a tentative period to the final word;
            // strip pause punctuation at the hypothesis tail so resumed speech never reads "word. next".
            if currStart + matched == current.count, let last = batch.last {
                let cleaned: String = Self.stripTrailingPausePunctuation(last)
                if !cleaned.isEmpty { batch[batch.count - 1] = cleaned }
            }
            committed.append(contentsOf: batch)
        }
        previous = current
        consumed = currStart + matched
        return text
    }

    private func alignedStart(in tokens: [String]) -> Int {
        guard let anchor: String = committed.last, consumed > 0 else { return 0 }
        let expected: Int = consumed - 1
        let target: String = Self.spelling(anchor)
        if expected < tokens.count, Self.spelling(tokens[expected]) == target {
            return expected + 1
        }
        let low: Int = max(0, expected - 2)
        let high: Int = min(tokens.count - 1, expected + 2)
        if low <= high {
            for offset in 1...2 {
                let forward: Int = expected + offset
                if forward >= low, forward <= high, Self.spelling(tokens[forward]) == target {
                    return forward + 1
                }
                let backward: Int = expected - offset
                if backward >= low, backward <= high, Self.spelling(tokens[backward]) == target {
                    return backward + 1
                }
            }
        }
        return min(consumed, tokens.count)
    }

    private static func stripTrailingPausePunctuation(_ word: String) -> String {
        var scalars: Substring.UnicodeScalarView = word[...].unicodeScalars
        while let last = scalars.last, trailingPausePunctuation.contains(last) {
            scalars = scalars.dropLast()
        }
        return String(scalars)
    }

    private static func spelling(_ word: String) -> String {
        let stripped: String = word.trimmingCharacters(in: .punctuationCharacters).lowercased()
        return stripped.isEmpty ? word : stripped
    }
}
