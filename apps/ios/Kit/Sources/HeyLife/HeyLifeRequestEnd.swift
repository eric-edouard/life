import AudioPipeline
import Foundation

/// Where his request ends in what was heard since "Hey Life", by the paired computer's reading of its lines
/// (`read_hey_life_request_end`): which lines to ask about, and when two answers agree enough to close it. It holds no
/// ask, clock or connection; `HeyLifeRun` asks, checks the answer still counts, and cuts.
///
/// A border between two lines is an instant: where an earlier preview's audio ended. A word belongs to the stretch its
/// start falls in, so a preview that rewords, lengthens or shortens what came before moves no border.
struct HeyLifeRequestEnd {
    /// The words said in one stretch between two borders, up to where the last of them ends. Stretch -1 is the request a
    /// follow-up adds to, put before its words.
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

    private var ask: UUID?
    private var borders: [Date] = []
    private var words = ""
    /// The newest lines not asked about yet.
    private var waiting: Question?
    /// The stretch the answer before this one named, with words after it.
    private var named: Int?

    /// A new preview: its lines wait to be asked about when it brought new words and holds two of them. `request`: what a
    /// follow-up adds to, its first line, so an answer of 1 says none of the follow-up is for Life.
    mutating func heard(_ preview: HeyLifeLiveWords.Preview, addingTo request: String? = nil) {
        if preview.ask != ask {
            self = Self()
            ask = preview.ask
        }
        var lines = lines(of: preview)
        if let request { lines.insert(Line(stretch: -1, text: request, end: preview.audioStart), at: 0) }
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

    /// The paired computer's answer: the number of the request's last line, or nil for none. Returns the request's lines
    /// once this answer and the one before it, each to its own preview, name the same stretch with words after it.
    mutating func answered(_ last: Int?, to question: Question) -> ArraySlice<Line>? {
        let before = named
        named = nil
        guard let last, last >= 1, last < question.lines.count else { return nil }
        named = question.lines[last - 1].stretch
        return named == before ? question.lines[..<last] : nil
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
