import Foundation

/// What the Lock Screen and the Dynamic Island draw for a `LifeActivityState`: the one place its words, its mark and its
/// link are chosen, one exhaustive mapping so a new state fails to compile until it has them. One thing leads: what
/// needs him, then what went wrong, then what Life is doing, then the agents.
public struct LifeActivityPresentation: Hashable, Sendable {
    /// The one picture that carries the state; each surface draws its own size of it.
    public enum Mark: Hashable, Sendable {
        /// "Hey Life"'s own mark: the bars that hear him, Life's L, the tick, the flag.
        case ask(HeyLifePresentation.Glyph, level: Double?)
        /// His computer out of reach (`isQuiet`: it stopped saying anything), or this phone offline.
        case computer(isQuiet: Bool)
        case offline
        case needsHim
        /// A ring for each agent.
        case agents
    }

    public let mark: Mark
    public let title: String
    /// What follows the title, quieter.
    public let detail: String?
    /// His live words while they are heard.
    public let words: String?
    /// The answer's first line: it takes the title's place.
    public let answer: String?
    /// When the recording that leads began: each surface runs its time from here.
    public let recordingSince: Date?
    /// Life is on it now: the title takes the thread's shimmer, once a step.
    public let isWorking: Bool
    /// The state in one or two words, where only that fits (the island's compact side).
    public let word: String
    /// The agents beside the lead, or leading it (`mark` is then `agents`); empty when they aren't shown.
    public let agents: [LifeActivityState.Agent]
    public let agentsLine: String?
    /// Where a tap opens Life (`life://open?screen=`).
    public let link: URL

    private init(
        mark: Mark, title: String, detail: String? = nil, words: String? = nil, answer: String? = nil,
        recordingSince: Date? = nil, isWorking: Bool = false, word: String, link: URL
    ) {
        (self.mark, self.title, self.detail, self.words, self.answer) = (mark, title, detail, words, answer)
        (self.recordingSince, self.isWorking, self.word, self.link) = (recordingSince, isWorking, word, link)
        (agents, agentsLine) = ([], nil)
    }

    private init(_ lead: Self, beside state: LifeActivityState) {
        (mark, title, detail, words, answer) = (lead.mark, lead.title, lead.detail, lead.words, lead.answer)
        (recordingSince, isWorking, word, link) = (lead.recordingSince, lead.isWorking, lead.word, lead.link)
        agents = state.agents
        agentsLine = state.agentCount == 1 ? state.agents.first?.line : Self.agentsWorking(state.agentCount)
    }

    private init(agentsOf state: LifeActivityState, link: URL) {
        let only = state.agentCount == 1 ? state.agents.first : nil
        mark = .agents
        title = only?.line ?? Self.agentsWorking(state.agentCount)
        let facts = [
            only.flatMap { $0.doing == nil ? nil : $0.title }, only?.step.map { "Step \($0.at) of \($0.of)" },
        ].compactMap { $0 }
        detail = facts.isEmpty ? nil : facts.joined(separator: " · ")
        word = only.map { $0.step.map { "\($0.at) of \($0.of)" } ?? "Working" } ?? "\(state.agentCount)"
        (words, answer, recordingSince, isWorking, agentsLine) = (nil, nil, nil, false, nil)
        agents = state.agents
        self.link = link
    }

    /// `isStale`: its `staleDate` passed with nothing new, so it says only what is still true.
    public init(_ state: LifeActivityState, isStale: Bool = false) {
        let ask = Ask(state.lead)
        let link = HeyLifePresentation.link(entry: ask?.entry, action: nil)
        if state.needs == .face, !isStale {
            self.init(
                mark: .needsHim, title: "Confirm in Life", detail: "Life waits for you to finish this request",
                word: "Needs you", link: link)
            return
        }
        guard let ask else {
            self.init(sendOrVoice: state.lead, isStale: isStale)
            return
        }
        switch ask {
        case .answering(_, _, let step) where isStale:
            self.init(quietSince: state.at, doing: step, link: link)
        case .answered where isStale && state.agentsLead:
            self.init(quietSince: state.at, doing: nil, link: link)
        case .answered where state.agentsLead && state.agentCount > 0:
            self.init(agentsOf: state, link: link)
        case .answering(_, let asked, let step):
            let lead = Self(
                mark: .ask(.answering, level: nil), title: step ?? "Life is answering",
                detail: asked.map { "“\($0)”" }, isWorking: true, word: "Answering", link: link)
            self = state.agentCount > 0 ? Self(lead, beside: state) : lead
        case .answered(_, let firstLine):
            let lead = Self(
                mark: .ask(.answered, level: nil), title: "Life answered you", answer: firstLine, word: "Answered",
                link: link)
            self = state.agentCount > 0 && !isStale ? Self(lead, beside: state) : lead
        case .ended(_, let line):
            let (first, rest) = Self.sentences(line)
            self.init(mark: .ask(.ended, level: nil), title: first, detail: rest, word: "Stopped", link: link)
        }
    }

    private init(quietSince at: Date?, doing: String?, link: URL) {
        let last = at.map { "Last heard \($0.formatted(date: .omitted, time: .shortened))" }
        // The step reads on inside the sentence: "Last heard 14:02, checking your calendar".
        let step = doing.map { $0.prefix(1).lowercased() + $0.dropFirst() }
        self.init(
            mark: .computer(isQuiet: true), title: "No news from your computer",
            detail: last.map { [$0, step].compactMap { $0 }.joined(separator: ", ") } ?? doing, word: "No news",
            link: link)
    }

    /// An ask Life has, whichever way it was asked: the two are drawn alike.
    private enum Ask {
        case answering(entry: Int?, asked: String?, step: String?)
        case answered(entry: Int?, firstLine: String?)
        case ended(entry: Int?, line: String)

        init?(_ lead: LifeActivityState.Lead) {
            switch lead {
            case .heyLife(let state):
                switch state.phase {
                case .listening, .transcribing, .ended: return nil
                case .answering(let entry, let step):
                    self = .answering(entry: entry, asked: state.asked ?? state.sent, step: step)
                case .answered(let entry, let firstLine): self = .answered(entry: entry, firstLine: firstLine)
                case .entryEnded(let entry, let line, _): self = .ended(entry: entry, line: line)
                }
            case .asked(let state):
                switch state.phase {
                case .sending, .waiting: return nil
                case .answering(let entry, let step):
                    self = .answering(entry: entry, asked: state.asked, step: step)
                case .answered(let entry, let firstLine): self = .answered(entry: entry, firstLine: firstLine)
                case .entryEnded(let entry, let line, _): self = .ended(entry: entry, line: line)
                }
            case .send, .dictating: return nil
            }
        }

        var entry: Int? {
            switch self {
            case .answering(let entry, _, _), .answered(let entry, _), .ended(let entry, _): entry
            }
        }
    }

    /// What only the phone knows: his voice being heard, words on their way, a send, a dictation.
    private init(sendOrVoice lead: LifeActivityState.Lead, isStale: Bool) {
        let thread = HeyLifePresentation.link(entry: nil, action: nil)
        switch lead {
        case .heyLife(let state):
            let shown = HeyLifePresentation(state.shown(isStale: isStale))
            guard case .ended(let end) = state.shown(isStale: isStale).phase else {
                self.init(
                    mark: .ask(shown.glyph, level: shown.level), title: shown.title, detail: shown.subline,
                    words: shown.words, isWorking: shown.glyph == .answering, word: shown.word, link: shown.link)
                return
            }
            let (first, rest) = Self.sentences(shown.title)
            let (mark, word): (Mark, String) =
                switch end {
                case .macNotAnswering, .unknownPhone: (.computer(isQuiet: false), "Waiting")
                case .offline: (.offline, "Waiting")
                case .noNews: (.computer(isQuiet: true), "No news")
                case .pendantDropped, .liveLost, .uploadFailed: (.ask(.ended, level: nil), "Waiting")
                case .transcriptionOff, .wakeRefused: (.ask(.ended, level: nil), "Stopped")
                case .spokenCancelled: (.ask(.ended, level: nil), "Cancelled")
                }
            self.init(mark: mark, title: first, detail: rest, word: word, link: shown.link)
        case .asked(let state):
            let quoted = state.asked.map { "“\($0)”" }
            if isStale {
                self.init(
                    mark: .ask(.ended, level: nil), title: "Open Life to send it", detail: quoted, word: "Waiting",
                    link: thread)
                return
            }
            guard case .waiting(let count, let reach) = state.phase else {
                self.init(
                    mark: .ask(.answering, level: nil), title: "Sending…", detail: quoted, isWorking: true,
                    word: "Sending", link: thread)
                return
            }
            if reach == .unknownPhone {
                self.init(
                    mark: .computer(isQuiet: false),
                    title: "Your computer doesn’t know this phone",
                    detail: "Open Life.", word: "Waiting", link: thread)
                return
            }
            let isOffline = reach == .offline
            let (waits, go) = count == 1 ? ("1 request waits", "It goes") : ("\(count) requests wait", "They go")
            self.init(
                mark: isOffline ? .offline : .computer(isQuiet: false),
                title: isOffline ? "You’re offline" : "Your computer isn’t answering",
                detail: "\(waits). \(go) when \(isOffline ? "you’re" : "it’s") back.", word: "Waiting", link: thread)
        case .send(.sending):
            self.init(
                mark: .ask(.answering, level: nil), title: isStale ? "Open Life to check it" : "Sending your message",
                isWorking: !isStale, word: "Sending", link: thread)
        case .send(.sent): self.init(mark: .ask(.answered, level: nil), title: "Sent", word: "Sent", link: thread)
        case .send(.failed(let line)):
            let (first, rest) = Self.sentences(line)
            self.init(mark: .ask(.ended, level: nil), title: first, detail: rest, word: "Not sent", link: thread)
        case .dictating(.recording(let since)) where !isStale:
            self.init(
                mark: .ask(.listening, level: nil), title: "Dictating to Life", detail: "Tap to go back",
                recordingSince: since, word: "Recording", link: thread)
        case .dictating:
            self.init(
                mark: .ask(.ended, level: nil), title: "Recording stopped", detail: "Open Life for your words",
                word: "Stopped", link: thread)
        }
    }

    private static func agentsWorking(_ count: Int) -> String {
        count == 1 ? "1 agent working" : "\(count) agents working"
    }

    /// A reason's first sentence, which names what happened, and the rest, which says what follows.
    static func sentences(_ line: String) -> (first: String, rest: String?) {
        guard let end = line.range(of: ". ") else {
            return (line.hasSuffix(".") ? String(line.dropLast()) : line, nil)
        }
        let rest = line[end.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
        return (String(line[..<end.lowerBound]), rest.isEmpty ? nil : rest)
    }
}
