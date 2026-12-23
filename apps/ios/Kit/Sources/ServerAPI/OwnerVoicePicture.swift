import Foundation

extension OwnerVoiceStatus {
    /// Whether Life knows his voice, from one sample on; nil when his computer can't say.
    public var isConfirmed: Bool? {
        switch state {
        case .ready: true
        case .needed, .retry: false
        case .unavailable, .busy, .unknown: nil
        }
    }

    /// How many samples his computer holds; nil when it can't say, or doesn't count them.
    public var samples: Int? {
        switch state {
        case .ready: exemplars.map { max(0, $0) }
        case .needed, .retry: max(0, exemplars ?? 0)
        case .unavailable, .busy, .unknown: nil
        }
    }

    /// Why his computer can't say; nil when it did.
    public var unknownLine: String? {
        switch state {
        case .ready, .needed, .retry: nil
        case .unavailable: unavailableLine
        case .busy: "Your computer is busy. Try again in a moment."
        case .unknown: "Update Life on your iPhone and computer to set up your voice."
        }
    }
}

/// What Voice recognition says about where his voice stands. A count shows only when his computer gave one.
public enum VoiceRecognitionWords {
    /// What he reads for a sample, long enough for his computer.
    public static let lines =
        "“This morning I took the long way home through the park. The air was cool, the streets were quiet, and the bakery had just opened.”"

    /// Once a sample is saved: whether Life knows him now, or how many more it needs.
    public static func saved(_ status: OwnerVoiceStatus) -> (title: String, detail: String) {
        guard status.isConfirmed != true else {
            return ("Life knows your voice", "It gets better with each clip you confirm.")
        }
        let left = OwnerVoiceStatus.readyExemplars - (status.samples ?? 0)
        return ("Your sample is saved", left > 0 ? "\(left) more and Life knows your voice." : "Life learns from it.")
    }

    public static func samples(_ count: Int) -> String { count == 1 ? "1 sample" : "\(count) samples" }

    /// Under the page's title. `status` nil: his computer didn't answer, or hasn't yet (`isReading`).
    public static func subtitle(_ status: OwnerVoiceStatus?, isReading: Bool = false) -> String {
        guard let isConfirmed = status?.isConfirmed else {
            return isReading ? "Does Life know your voice?" : "Life can’t tell yet if it knows your voice."
        }
        guard isConfirmed else { return "Life doesn’t know your voice yet." }
        return status?.samples.map { "Life knows your voice, from \(samples($0))." } ?? "Life knows your voice."
    }

    /// Under the picture, with no clip to check. `hasLooked`: his computer said there is none.
    public static func standing(
        _ status: OwnerVoiceStatus?, hasLooked: Bool
    ) -> (title: String, detail: String?) {
        guard let status else { return ("Unknown", "Your computer didn’t answer.") }
        guard let isConfirmed = status.isConfirmed else { return ("Unknown", status.unknownLine) }
        let count = status.samples
        if isConfirmed {
            return (count.map(samples) ?? "Your voice is set up", hasLooked ? "Nothing left to check" : nil)
        }
        return (status.canRecord ? "Read a few lines, and Life knows you" : status.unavailableLine, nil)
    }
}

/// The lines he reads, lit word by word at a calm reading pace: a guide for his eyes. The phone doesn't follow his words.
public enum VoiceReadAlong {
    private static let wordsPerSecond = 2.4

    /// `lines` up to where a calm reader is after `seconds`, then the rest.
    public static func split(_ lines: String, after seconds: TimeInterval) -> (read: String, ahead: String) {
        let words = lines.split(separator: " ", omittingEmptySubsequences: false)
        let read = min(max(Int(seconds * wordsPerSecond), 0), words.count)
        let (said, left) = (words.prefix(read).joined(separator: " "), words.dropFirst(read).joined(separator: " "))
        return (read == 0 || left.isEmpty ? said : said + " ", left)
    }

    /// How long all of it takes.
    public static func length(of lines: String) -> TimeInterval {
        Double(lines.split(separator: " ").count) / wordsPerSecond
    }
}

/// The ring of rays: one for each sample, clockwise from the top. Below `places` the empty places still show. Past
/// `most` the ring is full and goes around again: a new sample makes one ray longer, so every sample still shows.
public enum VoiceRays {
    public static let places = 24
    public static let most = 72

    /// How many places the ring has for `drawn` samples, which moves between two counts while one is added.
    public static func count(for drawn: Double) -> Double { min(max(drawn, Double(places)), Double(most)) }

    /// How many samples the ray at `index` holds: 0 is an empty place, a fraction the one on its way.
    public static func samples(at index: Int, drawn: Double) -> Double {
        let left = drawn - Double(index)
        guard left > 0 else { return 0 }
        let laps = (left / Double(most)).rounded(.down)
        return laps + min(left - laps * Double(most), 1)
    }

    /// How long a ray is, as a share of the way from one sample's length to the longest: each lap adds less.
    public static func growth(samples: Double) -> Double { samples > 1 ? 1 - pow(0.8, samples - 1) : 0 }
}

/// A sound's loudness over time, 0 to 1: the microphone's as it came, or a clip's from its words' times.
public struct SoundTrace: Sendable, Equatable {
    public static let every = 0.06
    /// How long a sound takes from the top of the ring down both sides to its foot.
    public static let around = 0.9

    private var levels: [Double] = []

    public init() { /* nothing heard yet */  }

    /// A clip whose loudness the phone doesn't have: loud while a word is said, quiet between two.
    public init(words: [[Int64]]) {
        for word in words {
            guard word.count >= 2, word[1] > word[0] else { continue }
            let (start, end) = (Double(word[0]) / 1000, Double(word[1]) / 1000)
            hear(0, at: start)
            for step in 1...max(1, Int((end - start) / Self.every)) {
                let at = start + Double(step) * Self.every
                hear(sin(.pi * min(max((at - start) / (end - start), 0), 1)), at: at)
            }
        }
    }

    /// Takes the loudness heard at `seconds`, for all the time since the last one: a late sample keeps the clock.
    public mutating func hear(_ level: Double, at seconds: Double) {
        let wanted = Int((seconds / Self.every).rounded()) + 1
        guard wanted > levels.count else { return }
        levels.append(contentsOf: repeatElement(min(max(level, 0), 1), count: wanted - levels.count))
    }

    /// The loudness at `seconds`, between its two nearest samples; 0 before the sound and after it.
    public func level(at seconds: Double) -> Double {
        let place = seconds / Self.every
        guard place >= 0, place < Double(levels.count) else { return 0 }
        let index = Int(place)
        let next = index + 1 < levels.count ? levels[index + 1] : levels[index]
        return levels[index] + (next - levels[index]) * (place - Double(index))
    }

    /// The loudness a ray draws `turn` of the way around (0 to 1), `seconds` into the sound.
    public func level(at seconds: Double, turn: Double) -> Double {
        level(at: seconds - min(turn, 1 - turn) * 2 * Self.around)
    }
}

/// How long he has to talk: his computer takes 8 to 20 seconds, so a little over the least, for the pauses.
public enum VoiceSampleLength {
    public static let enough: TimeInterval = 10
    public static let most: TimeInterval = 20

    public static func isEnough(_ seconds: TimeInterval) -> Bool { seconds >= enough }

    public static func line(after seconds: TimeInterval) -> String {
        let left = Int((enough - seconds).rounded(.up))
        if left <= 0 { return "Listening. Stop when you like." }
        return left == 1 ? "Listening, 1 second to go" : "Listening, \(left) seconds to go"
    }
}
