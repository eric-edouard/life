import Foundation
import LifeWire

/// One of Life's questions as it stands in the thread (`LifeThread.questions(in:)`).
public struct AskedQuestion: Equatable, Identifiable, Sendable {
    public enum State: Equatable, Sendable {
        case open
        case answered(String)
        /// Life knows the answer, or it no longer matters: `how`, in its words.
        case settled(how: String?)
    }
    /// Where his tapped or written answer stands with Life.
    public enum Delivery: Equatable, Sendable {
        /// Sent to Life and actively running (`UUID` is the entry carrying live progress).
        case working(UUID)
        /// Waiting offline to be sent.
        case waiting
        /// Life answered or settled this question.
        case settled
        /// Sending failed or was stopped.
        case failed
    }
    /// Its place in its block.
    public let id: Int
    public let question: LifeBlock.Question
    public let state: State
    public let delivery: Delivery
    /// The answer he gave before he opened it again.
    public let picked: String?
    /// Asked alone: its answered line needs no name.
    public let isAlone: Bool

    public init(
        id: Int, question: LifeBlock.Question, state: State = .open, delivery: Delivery = .settled,
        picked: String? = nil, isAlone: Bool = true
    ) {
        (self.id, self.question, self.state, self.delivery) = (id, question, state, delivery)
        (self.picked, self.isAlone) = (picked, isAlone)
    }
}

/// His answers to the questions of one entry, as one ask: its key and its words, which Life's server reads the same way
/// (`agent-service-reads/open-questions.ts`).
enum QuestionReply {
    /// The key of his reply number `reply` (0 first, more when he changes an answer) to entry `entry`'s questions: the
    /// same on each of his devices, so Life takes it once.
    static func key(entry: Int, reply: Int) -> String {
        String(format: "00000000-%04x-4000-8000-%012d", reply, entry)
    }

    /// The key of a tap on any other words Life wrote: the same start, and no entry's number.
    static func tapKey() -> String {
        "00000000-0000-4000-8000-" + String(format: "f%011llx", UInt64.random(in: 0..<(1 << 44)))
    }

    /// Whether `key` is an answer or any other tap (`isQuestionAskKey` on the server).
    static func isTap(_ key: String?) -> Bool {
        key?.wholeMatch(of: #/00000000-[0-9a-f]{4}-4000-8000-[0-9a-f]{12}/#) != nil
    }

    static func parse(_ key: String?) -> (entry: Int, reply: Int)? {
        let parts = (key ?? "").split(separator: "-")
        guard parts.count == 5, parts[0] == "00000000", parts[1].count == 4, parts[2] == "4000", parts[3] == "8000",
            parts[4].count == 12, let reply = Int(parts[1], radix: 16), let entry = Int(parts[4])
        else { return nil }
        return (entry, reply)
    }

    /// `picks` by question, as he reads them: the answer alone, or `<name>: <answer>` lines when several were asked.
    static func words(_ picks: [Int: String], to questions: [LifeBlock.Question]) -> String {
        questions.indices.compactMap { at in
            picks[at].map { pick in questions.count == 1 ? pick : "\(questions[at].name ?? ""): \(pick)" }
        }
        .joined(separator: "\n")
    }

    /// Which of `questions` a reply's `words` answer, and what.
    static func answers(in words: String, to questions: [LifeBlock.Question]) -> [Int: String] {
        if questions.count == 1 { return words.isEmpty ? [:] : [0: words] }
        var answers: [Int: String] = [:]
        for line in words.split(separator: "\n") {
            for (at, question) in questions.enumerated() {
                let start = "\(question.name ?? ""): "
                if line.hasPrefix(start) { answers[at] = String(line.dropFirst(start.count)) }
            }
        }
        return answers
    }
}
