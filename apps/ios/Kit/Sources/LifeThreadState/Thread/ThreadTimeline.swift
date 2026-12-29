import CryptoKit
import Foundation
import LifeWire

/// The main thread as it is drawn, top to bottom (`ThreadView`): a continuous chronological list of turns with quiet
/// day boundaries (named in each turn's time zone). Pure: worked out once per draw from the thread and the calendar.
public struct ThreadTimeline {
    /// One turn: his ask and Life's answer, or an agent's late reply with the ask it answers (`origin`), where it arrived.
    public struct Turn: Equatable, Identifiable, Sendable {
        public let entry: ThreadEntry
        public let origin: ThreadEntry?
        /// Draft cards directly following this answer already provide its destination.
        public fileprivate(set) var draftDestinations: Set<String> = []
        /// Keep the original entry for actions even when its answer follows another bubble.
        public fileprivate(set) var response: ThreadEntry?
        /// The rings standing one after the other with nothing said between, drawn as one message, a row each: this turn's
        /// own and those before it. Empty for one alone.
        public fileprivate(set) var rings: [ThreadEntry] = []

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
            let hasVoiceHeard =
                entry.voiceExchange?.heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            return origin == nil && !(isAnsweredAbove && entry.phase != .waiting && entry.phase != .failed)
                && entry.tap != true && !(entry.words.isEmpty && (entry.files ?? []).isEmpty && !hasVoiceHeard)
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
        /// An agent's question or draft that waits on him, at the time it was asked (`ThreadRequests.threadRows`).
        /// `isIndependent` is true when it arrives on its own rather than directly attached to the preceding answer turn.
        case request(RequestThreadItem, day: Mark?, isDayApart: Bool, isIndependent: Bool)
        /// Optimistic spoken wake shown in the turn list until the server-originated spoken ask lands.
        case spokenWake(UUID)

        public var id: String {
            switch self {
            case .turn(let turn, _, _, _): turn.id.uuidString
            case .request(let ask, _, _, _): "ask \(ask.ref)"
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
            case .request(let ask, _, _, _): ThreadTimeline.rowID(ofRequest: ask.ref)
            case .spokenWake(let id): id
            }
        }
    }

    /// The scroll knows its rows by UUID: a request's is drawn from its ref, the same at every read.
    static func rowID(ofRequest ref: String) -> UUID {
        SHA256.hash(data: Data(ref.utf8)).withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
    }

    public let lines: [Line]
    /// The newest turn in the conversation: only its faces and offers take a tap (a question takes one while it waits, on any turn).
    public let latest: UUID?
    private let holders: [UUID: UUID]

    /// The line a pin holds: the last one, past his answers to the questions above it (they share its room) and past a
    /// spoken wake, which draws nothing.
    public var lastRead: Int? { lines.lastIndex { !$0.isSpokenWake && !$0.isUnderItsQuestions } }

    /// Where what is drawn starts: at `oldest`; once that line left the thread (a request answered, rings together), at the
    /// first one still drawn, so what he reads stays; else at the newest `count`.
    public func firstDrawn(from oldest: UUID?, count: Int, isDrawn: (UUID) -> Bool) -> Int {
        lines.firstIndex { $0.turnID == oldest } ?? lines.firstIndex { isDrawn($0.turnID) }
            ?? max(0, lines.count - count)
    }

    public init(
        entries: [ThreadEntry], lateReplies: (Int) -> [ThreadEntry], calendar: Calendar,
        requests: [RequestThreadItem] = [], pendingSpokenWakeID: UUID? = nil,
        dismissedIndependent: Set<String> = [], replacedHere: Set<String> = []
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
            turns[index].isAnsweredAbove =
                above.entry.entry == asked
                || (above.isAnsweredAbove && above.entry.answersQuestionsOf == asked
                    && above.response?.phase != .answered)
            turns[index].isUnderItsQuestions =
                above.entry.entry == asked || (above.isUnderItsQuestions && above.entry.answersQuestionsOf == asked)
        }
        let attachedRefs: Set<String> =
            dismissedIndependent.isEmpty
            ? []
            : Set(
                turns.compactMap { turn -> [String]? in
                    guard let reply = turn.response, reply.phase == .answered else { return nil }
                    return reply.refs
                }.flatMap(\.self))
        let apartAt = requests.compactMap { ask -> Date? in
            guard let at = ask.at else { return nil }
            if dismissedIndependent.contains(ask.ref),
                !attachedRefs.contains(ask.ref),
                ask.requestForOwner?.replaces.map(attachedRefs.contains) != true
            {
                return nil
            }
            return at
        }
        turns = Self.together(turns, apartAt: apartAt)
        (latest, holders) = (
            turns.last?.id,
            turns.reduce(into: [:]) { holders, turn in for ring in turn.rings { holders[ring.id] = turn.id } }
        )
        var lines: [Line] = []
        lines.reserveCapacity(turns.count + requests.count)
        var precedingTurn: Int?
        var lastDay: DateComponents?
        func mark(_ at: Date, zone: String?) -> Mark? {
            let day = calendar.dayOf(at, zone: zone)
            defer { lastDay = day }
            return day == lastDay ? nil : .day(at, zone: zone)
        }
        var asks = requests.sorted { ($0.at ?? .distantFuture) < ($1.at ?? .distantFuture) }[...]
        func putAsks(before end: Date) {
            while let ask = asks.first, (ask.at ?? .distantFuture) <= end {
                var isIndependent = true
                if let index = precedingTurn,
                    case .turn(var turn, let day, let apart, let gap) = lines[index],
                    let reply = turn.response, reply.phase == .answered
                {
                    let replaces = ask.requestForOwner?.replaces ?? ask.asked?.replaces
                    let matchesRef = reply.refs.contains(ask.ref)
                    let matchesReplaced = replaces.map(reply.refs.contains) == true
                    if matchesRef || matchesReplaced {
                        isIndependent = false
                        // Keep draft destination suppressed even after the draft settles so the prose link never re-lights.
                        if ask.requestForOwner?.draft != nil || ask.asked?.draft != nil {
                            if matchesRef { turn.draftDestinations.insert(ask.ref) }
                            if let replaces, matchesReplaced { turn.draftDestinations.insert(replaces) }
                            lines[index] = .turn(turn, day: day, isDayApart: apart, isApart: gap)
                        }
                        // If the reply already renders this request inside an `items` block, skip the duplicate row.
                        let isListed = AnswerPart.parts(of: reply.answer ?? "").contains { part in
                            guard case .block(.items(let listed)) = part else { return false }
                            return listed.contains(ask.ref)
                                || replaces.map { listed.contains($0) && replacedHere.contains($0) } == true
                        }
                        if isListed {
                            asks.removeFirst()
                            continue
                        }
                    }
                }
                if isIndependent, dismissedIndependent.contains(ask.ref) {
                    asks.removeFirst()
                    continue
                }
                let isDayApart = !lines.isEmpty
                lines.append(
                    .request(
                        ask, day: ask.at.flatMap { mark($0, zone: nil) }, isDayApart: isDayApart,
                        isIndependent: isIndependent))
                asks.removeFirst()
            }
        }
        for turn in turns {
            putAsks(before: turn.entry.at)
            let isApart = !lines.isEmpty
            let day = mark(turn.entry.at, zone: turn.entry.timeZone)
            precedingTurn = lines.count
            lines.append(.turn(turn, day: day, isDayApart: isApart, isApart: isApart))
        }
        putAsks(before: .distantFuture)
        if let pendingSpokenWakeID { lines.append(.spokenWake(pendingSpokenWakeID)) }
        self.lines = lines
    }

    /// The turn drawing entry `id`: itself, or the message several rings share.
    public func turnID(of id: UUID) -> UUID { holders[id] ?? id }

    /// True when `workingID` sits as a contiguous reply turn directly beneath the question turn at `index`.
    public func hasReplyDirectlyBelow(turnAt index: Int, workingID: UUID) -> Bool {
        var next = index + 1
        while next < lines.count, lines[next].isUnderItsQuestions {
            if case .turn(let turn, _, _, _) = lines[next],
                turn.response?.id == workingID || turn.entry.id == workingID
            {
                return true
            }
            next += 1
        }
        return false
    }

    /// The question turn directly above `index` when `lines[index]` is one of its contiguous `isUnderItsQuestions` replies.
    public func questionTurnAbove(replyAt index: Int) -> Turn? {
        guard lines.indices.contains(index), lines[index].isUnderItsQuestions else { return nil }
        var prev = index - 1
        while prev >= 0, lines[prev].isUnderItsQuestions { prev -= 1 }
        guard prev >= 0, case .turn(let turn, _, _, _) = lines[prev] else { return nil }
        return turn
    }

    /// Rings in a row as one turn, the newest's; a card asked between two (`apartAt`) keeps them apart.
    private static func together(_ turns: [Turn], apartAt asked: [Date]) -> [Turn] {
        turns.reduce(into: []) { out, turn in
            guard turn.origin == nil, turn.entry.reminder != nil, let last = out.last, last.origin == nil,
                last.entry.reminder != nil,
                !asked.contains(where: { $0 > last.entry.at && $0 <= turn.entry.at })
            else { return out.append(turn) }
            var turn = turn
            turn.rings = (last.rings.isEmpty ? [last.entry] : last.rings) + [turn.entry]
            out[out.count - 1] = turn
        }
    }
}
