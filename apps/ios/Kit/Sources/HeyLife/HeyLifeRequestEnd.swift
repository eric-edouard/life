import AudioPipeline
import Foundation

/// Fast intent and request-end reading from the paired computer (`read_hey_life_request_end`).
public enum HeyLifeRequestEndReading: Equatable, Sendable {
    case request(last: Int)
    case cancelled
    case noRequest
}

/// Where his request ends in what was heard since "Hey Life", by the paired computer's reading of its lines
/// (`read_hey_life_request_end`): which lines to ask about, and when two answers agree enough to close or cancel it.
/// It holds no ask, clock or connection; `HeyLifeRun` asks, checks the answer still counts, and cuts or cancels.
///
/// A border between two lines is an instant: where an earlier preview's audio ended. A word belongs to the stretch its
/// start falls in, so a preview that rewords, lengthens or shortens what came before moves no border.
struct HeyLifeRequestEnd {
    /// The words said in one stretch between two borders, up to where the last of them ends.
    struct Line: Equatable {
        let stretch: Int
        let text: String
        let end: Date
    }

    /// The lines of one preview, asked about once.
    struct Question: Equatable {
        let lines: [Line]
        let audio: Range<Date>
    }

    enum Outcome: Equatable {
        case close(ArraySlice<Line>)
        case cancelled
    }

    private enum Agreed: Equatable {
        case stretch(Int)
        case cancelled
    }

    private var ask: UUID?
    private var borders: [Date] = []
    private var words = ""
    /// The newest lines not asked about yet.
    private var waiting: Question?
    /// What the answer before this one named, waiting for a second consecutive agreement.
    private var named: Agreed?

    /// A new preview: its lines wait to be asked about when it brought new words and holds two of them.
    mutating func heard(_ preview: HeyLifeLiveWords.Preview) {
        if preview.ask != ask {
            self = Self()
            ask = preview.ask
        }
        let lines = lines(of: preview)
        if lines.count > 1, preview.words != words {
            waiting = Question(lines: lines, audio: preview.audioStart..<preview.audioEnd)
        }
        words = preview.words
        if preview.audioEnd > borders.last ?? .distantPast { borders.append(preview.audioEnd) }
    }

    /// The lines to ask about now, once.
    mutating func next() -> Question? {
        defer { waiting = nil }
        return waiting
    }

    /// The question or its answer no longer counts: two answers must agree again from here.
    mutating func forget() {
        waiting = nil
        named = nil
    }

    /// The paired computer's answer to `question`.
    /// - Two consecutive `.request(last:)` readings naming the same stretch with words after it close the ask there.
    /// - Two consecutive `.cancelled` readings cancel the ask as spoken-cancelled.
    /// - `.noRequest` never cuts mid-speech (the speaker may still be stating their ask); only speech-end screening decides.
    mutating func answered(_ reading: HeyLifeRequestEndReading?, to question: Question) -> Outcome? {
        let before = named
        named = nil
        switch reading {
        case .request(let last) where last >= 1 && last < question.lines.count:
            let next = Agreed.stretch(question.lines[last - 1].stretch)
            named = next
            return next == before ? .close(question.lines[..<last]) : nil
        case .cancelled:
            named = .cancelled
            return before == .cancelled ? .cancelled : nil
        case .request, .noRequest, nil:
            return nil
        }
    }

    private func lines(of preview: HeyLifeLiveWords.Preview) -> [Line] {
        var lines: [Line] = []
        for word in preview.timed {
            let stretch = borders.count { $0 <= word.start }
            if let last = lines.last, last.stretch >= stretch {
                lines[lines.count - 1] = Line(
                    stretch: last.stretch, text: "\(last.text) \(word.text)", end: max(last.end, word.end))
            } else {
                lines.append(Line(stretch: stretch, text: word.text, end: word.end))
            }
        }
        return lines
    }
}
