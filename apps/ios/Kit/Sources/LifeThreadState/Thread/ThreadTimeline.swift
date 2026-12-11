import Foundation
import LifeWire

/// The main thread as it is drawn, top to bottom (`ThreadView`): Show earlier, the turns before this sitting with their
/// day and earlier greetings' marks, this sitting's opening, then its turns with the asks Life brought between them.
/// Pure: worked out once per draw from the thread, the opening screen and the calendar.
public struct ThreadTimeline {
    /// One turn: his ask and Life's answer, or an agent's late reply with the ask it answers (`origin`), where it arrived.
    public struct Turn: Equatable, Identifiable, Sendable {
        public let entry: ThreadEntry
        public let origin: ThreadEntry?
        public var id: UUID { entry.id }
        /// His ask heads it; a late reply or a tapped quick edit has no question bubble.
        public var hasQuestion: Bool { origin == nil && entry.tap != true }
    }

    /// A quiet line: a day (named in its zone), or an earlier greeting's time.
    public enum Mark: Equatable, Sendable {
        case day(Date, zone: String?)
        case clock(Date)
    }

    public enum Line: Equatable, Identifiable, Sendable {
        case showEarlier
        case mark(Mark)
        /// The greeting, the setup and what waits on him (`OpeningScreen`).
        case opening
        /// Asks Life brought since the opening, between two turns of this sitting.
        case brought([CardRow])
        /// A turn, after `day` when it starts one (`isDayApart`: a day stands above it, so the mark keeps a gap);
        /// `isApart`: a turn stands above it, so it keeps the turns' gap.
        case turn(Turn, day: Mark?, isDayApart: Bool, isApart: Bool)

        public var id: String {
            switch self {
            case .showEarlier: "earlier"
            case .mark(.day(let at, _)): "day \(at.timeIntervalSince1970)"
            case .mark(.clock(let at)): "clock \(at.timeIntervalSince1970)"
            case .opening: "opening"
            case .brought(let rows): "brought \(rows.first.map { "\($0)" } ?? "")"
            case .turn(let turn, _, _, _): turn.id.uuidString
            }
        }
    }

    public let lines: [Line]
    /// This sitting's newest turn: the one the thread follows. Turns before it stay behind Show earlier.
    public let latest: UUID?
    /// Nothing but the opening shows: no turn before it or after it, nothing brought.
    public let isOpeningOnly: Bool
    /// Every turn's instant and zone, oldest first: what Show earlier steps back through.
    public let dates: [(at: Date, zone: String?)]
    /// The oldest turn shown now: where Show earlier keeps him.
    public let firstShown: UUID?

    public init(
        entries: [ThreadEntry], lateReplies: (Int) -> [ThreadEntry], opening: OpeningScreen, calendar: Calendar
    ) {
        let late = entries.flatMap { origin in
            (origin.entry.map(lateReplies) ?? []).map { Turn(entry: $0, origin: origin) }
        }
        let turns = (entries.map { Turn(entry: $0, origin: nil) } + late).enumerated()
            .sorted { ($0.element.entry.at, $0.offset) < ($1.element.entry.at, $1.offset) }.map(\.element)
        let at = opening.at ?? .distantPast
        let history = turns.filter { opening.isShown($0.entry.at) && $0.entry.at < at }
        let sitting = turns.filter { !($0.entry.at < at) }
        let dayOf = { (e: ThreadEntry) in calendar.dayOf(e.at, zone: e.timeZone) }
        let greetings = { (after: Date?, upTo: Date) in
            opening.earlierGreetings.filter { d in opening.isShown(d) && (after.map { d > $0 } ?? true) && d < upTo }
                .map { Line.mark(.clock($0)) }
        }
        let brought = { (after: Date?, upTo: Date?) -> [Line] in
            let refs = opening.brought.filter { b in after.map { b.at >= $0 } ?? true && upTo.map { b.at < $0 } ?? true
            }
            return refs.isEmpty ? [] : [.brought(refs.map { .ask($0.ref) })]
        }
        let turn = { (t: Turn, previousDay: DateComponents?, isApart: Bool) in
            Line.turn(
                t, day: previousDay == dayOf(t.entry) ? nil : .day(t.entry.at, zone: t.entry.timeZone),
                isDayApart: previousDay != nil, isApart: isApart)
        }

        dates = turns.map { ($0.entry.at, $0.entry.timeZone) }
        var lines: [Line] = opening.earlierDay(of: dates, calendar: calendar) == nil ? [] : [.showEarlier]
        for (i, t) in history.enumerated() {
            let previous = i == 0 ? nil : history[i - 1].entry
            lines += greetings(previous?.at, t.entry.at)
            lines.append(turn(t, previous.map(dayOf), i > 0))
        }
        if opening.at != nil {
            lines += greetings(history.last?.entry.at, at)
            if let last = history.last?.entry {
                if dayOf(last) != calendar.dayOf(at) { lines.append(.mark(.day(at, zone: nil))) }
                lines.append(.mark(.clock(at)))
            }
            lines.append(.opening)
        }
        for (i, t) in sitting.enumerated() {
            let previous = i == 0 ? nil : sitting[i - 1].entry
            lines += brought(previous?.at ?? opening.at, t.entry.at)
            lines.append(turn(t, previous.map(dayOf) ?? opening.at.map { calendar.dayOf($0) }, i > 0))
        }
        lines += brought(sitting.last?.entry.at ?? opening.at, nil)

        self.lines = lines
        latest = sitting.last?.id
        isOpeningOnly = history.isEmpty && sitting.isEmpty && opening.brought.isEmpty
        firstShown = turns.first { opening.isShown($0.entry.at) }?.id
    }
}
