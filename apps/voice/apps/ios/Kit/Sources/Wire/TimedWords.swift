import Foundation

extension [[Int64]] {
    /// Of a passage's timed words (contract `TimedWords`: each `[start, end, length]`, in milliseconds from the
    /// passage's start and UTF-16 units of its text with the spacing before it), each word's range in `text` without
    /// that spacing; `nil` unless the words cover the whole text. The start of word `i` is `self[i][0]`.
    public func ranges(in text: String) -> [NSRange]? {
        var from = 0
        var ranges: [NSRange] = []
        for word in self {
            guard word.count == 3, word[2] >= 0, from + Int(word[2]) <= text.utf16.count else { return nil }
            let length = Int(word[2])
            let spacing = text.utf16.dropFirst(from).prefix(length)
                .prefix { Unicode.Scalar($0)?.properties.isWhitespace == true }.count
            ranges.append(NSRange(location: from + spacing, length: length - spacing))
            from += length
        }
        return from == text.utf16.count ? ranges : nil
    }

    /// The index of the word spoken `millis` in, the last begun; `nil` before the first.
    public func spokenIndex(at millis: Int64) -> Int? {
        lastIndex { $0.first ?? .max <= millis }
    }
}
