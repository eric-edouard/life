import Foundation
import LifeWire

/// The main thread as it is drawn, top to bottom (`ThreadView`): a continuous chronological list of turns with quiet
/// day boundaries (named in each turn's time zone). Pure: worked out once per draw from the thread and the calendar.
public struct ThreadTimeline {
    /// One turn: his ask and Life's answer, or an agent's late reply with the ask it answers (`origin`), where it arrived.
    public struct Turn: Equatable, Identifiable, Sendable {
        public let entry: ThreadEntry
        public let origin: ThreadEntry?
        /// Keep the original entry for actions even when its answer follows another bubble.
        public fileprivate(set) var response: ThreadEntry?

        init(entry: ThreadEntry, origin: ThreadEntry?) {
            self.entry = entry
            self.origin = origin
            response = entry
        }

        /// It answers the questions right above it, whose answered lines stand for his bubble.
        public fileprivate(set) var isAnsweredAbove = false

        /// It answers those questions with nothing but his other answers to them between: one he changed follows the first.
        public fileprivate(set) var isUnderItsQuestions = false

        public var id: UUID { entry.id }
        /// His ask heads it; a late reply, a tapped quick edit or a notice of Life's own has no question bubble, nor an
        /// answer to the questions right above unless it waits or failed.
        public var hasQuestion: Bool {
            origin == nil && !(isAnsweredAbove && entry.phase != .waiting && entry.phase != .failed)
                && entry.tap != true && !(entry.words.isEmpty && (entry.files ?? []).isEmpty)
        }
    }

    /// A quiet line naming a day in its local time zone.
    public enum Mark: Equatable, Sendable {
        case day(Date, zone: String?)
    }

    public enum Line: Equatable, Identifiable, Sendable {
        /// A turn, after `day` when it starts one (`isDayApart`: a turn stands above it, so the day mark keeps a gap);
        /// `isApart`: a turn stands above it, so it keeps the turns' gap.
        case turn(Turn, day: Mark?, isDayApart: Bool, isApart: Bool)
        /// Optimistic spoken wake shown in the turn list until the server-originated spoken ask lands.
        case spokenWake(UUID)

        public var id: String {
            switch self {
            case .turn(let turn, _, _, _): turn.id.uuidString
            case .spokenWake(let id): "wake \(id.uuidString)"
            }
        }

        /// His answer to the questions above, or to them once more.
        public var isUnderItsQuestions: Bool {
            if case .turn(let turn, _, _, _) = self { turn.isUnderItsQuestions } else { false }
        }

        public var isSpokenWake: Bool { if case .spokenWake = self { true } else { false } }

        public var turnID: UUID {
            switch self {
            case .turn(let turn, _, _, _): turn.id
            case .spokenWake(let id): id
            }
        }
    }

    public let lines: [Line]
    /// The newest turn in the conversation: only its faces and offers take a tap (a question takes one while it waits, on any turn).
    public let latest: UUID?

    /// The line a pin holds: the last one, past his answers to the questions above it (they share its room) and past a
    /// spoken wake, which draws nothing.
    public var lastRead: Int? { lines.lastIndex { !$0.isSpokenWake && !$0.isUnderItsQuestions } }

    public init(
        entries: [ThreadEntry], lateReplies: (Int) -> [ThreadEntry], calendar: Calendar,
        pendingSpokenWakeID: UUID? = nil
    ) {
        let late = entries.flatMap { origin in
            (origin.entry.map(lateReplies) ?? []).map { Turn(entry: $0, origin: origin) }
        }
        var turns = (entries.map { Turn(entry: $0, origin: nil) } + late).enumerated()
            .sorted { ($0.element.entry.at, $0.offset) < ($1.element.entry.at, $1.offset) }.map(\.element)
        var answerIndex: [Int: Int] = [:]
        for index in turns.indices where turns[index].origin == nil {
            let item = turns[index].entry
            if let number = item.entry { answerIndex[number] = index }
            guard let number = item.replyEntry, let previous = answerIndex[number], previous < index,
                var response = turns[previous].response
            else { continue }
            if let handed = item.handed, !handed.isEmpty {
                response.handed = (response.handed ?? []) + handed
            }
            turns[previous].response = nil
            turns[index].response = response
            answerIndex[number] = index
        }
        for index in turns.indices.dropFirst() where turns[index].origin == nil && turns[index - 1].origin == nil {
            guard let asked = turns[index].entry.answersQuestionsOf else { continue }
            let above = turns[index - 1]
            turns[index].isAnsweredAbove = above.entry.entry == asked
            turns[index].isUnderItsQuestions =
                above.entry.entry == asked || (above.isUnderItsQuestions && above.entry.answersQuestionsOf == asked)
        }
        let dayOf = { (e: ThreadEntry) in calendar.dayOf(e.at, zone: e.timeZone) }
        var lines: [Line] = []
        lines.reserveCapacity(turns.count)
        for (index, turn) in turns.enumerated() {
            let previousDay = index > 0 ? dayOf(turns[index - 1].entry) : nil
            let dayMark: Mark? = previousDay == dayOf(turn.entry) ? nil : .day(turn.entry.at, zone: turn.entry.timeZone)
            lines.append(.turn(turn, day: dayMark, isDayApart: previousDay != nil, isApart: index > 0))
        }
        if let pendingSpokenWakeID { lines.append(.spokenWake(pendingSpokenWakeID)) }
        self.lines = lines
        latest = turns.last?.id
    }
}
