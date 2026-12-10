import Foundation

extension Calendar {
    public func atZone(_ identifier: String?) -> Calendar {
        guard let identifier, let zone = TimeZone(identifier: identifier) else { return self }
        var calendar = self
        calendar.timeZone = zone
        return calendar
    }

    public func dayOf(_ date: Date, zone: String? = nil) -> DateComponents {
        atZone(zone).dateComponents([.era, .year, .month, .day], from: date)
    }
}

/// The opening screen (the app v4 prototype, his yes of 26 Nov 2026; in three parts, his words of 4 Dec 2026; across
/// relaunches, his yes of 6 Dec 2026). On a first launch, or back after `cleanAfter` or more away (relaunch included),
/// the thread opens clean: Life's greeting, then each part of Life's `opening` (what waits on him now, Life's
/// questions, done or still on) with its line, at most `cap` of its asks and a pill for the rest; his badge counts the
/// first part (`ThreadRead.nowAsks`). What came before is one Show earlier away, a day at a time, and an earlier
/// opening's greeting stays only as its time. Back sooner (even after a force close), the sitting continues.
public struct OpeningScreen: Codable, Equatable, Sendable {
    public static let cleanAfter: TimeInterval = 5 * 60
    public static let cap = 3
    private static let keptGreetings = 100

    /// One part of this opening as Life says it: its line, its first `cap` rows and the rest behind the pill.
    public struct Part: Codable, Equatable, Sendable {
        public let part: OpeningPart
        public let says: String
        public let top: [CardRow]
        public let more: [CardRow]
    }

    /// When the screen last opened clean: the greeting's time. Nil until the first opening.
    public private(set) var at: Date?
    /// This launch's earlier openings, oldest first: their greetings, kept only as their time.
    public private(set) var earlierGreetings: [Date] = []
    /// From when the thread shows; Show earlier moves it back a day at a time.
    public private(set) var shownFrom: Date?
    /// Life's greeting of this opening; nil before its first read.
    public private(set) var greeting: String?
    /// The parts of this opening: they keep their rows while he answers them (each row shows its own state).
    public private(set) var parts: [Part] = []
    /// The parts whose rest of asks shows, on their "Show N more" tap.
    public private(set) var showsMore: Set<OpeningPart> = []
    /// What waits on him that Life brought since the opening (new to the `now` part in a later read, never a your move
    /// card), each with when it came: the newest shows unfolded at the bottom of the thread, led by its context (the
    /// prototype's `bring`).
    public private(set) var brought: [Brought] = []
    public struct Brought: Codable, Equatable, Sendable {
        public let ref: String
        public let at: Date
    }
    private var hasRows = false
    public private(set) var leftAt: Date?

    public init() {}

    /// Whether a recorded leave is still within `cleanAfter` of `now`.
    private func isWithinCleanWindow(at now: Date) -> Bool {
        leftAt.map { now.timeIntervalSince($0) < Self.cleanAfter } ?? false
    }

    /// Clears the current sitting while preserving earlier greeting timestamps so Show earlier renders the same
    /// timeline whether iOS kept the process alive or relaunched it.
    private func cleaned() -> OpeningScreen {
        var next = OpeningScreen()
        next.earlierGreetings = Array((earlierGreetings + (at.map { [$0] } ?? [])).suffix(Self.keptGreetings))
        return next
    }

    /// What survives a launch at `now`: a sitting left within `cleanAfter` stays whole; anything older (or with no
    /// recorded leave, such as a first launch or crash) starts clean while preserving earlier greeting timestamps.
    public func acrossLaunch(at now: Date) -> OpeningScreen {
        isWithinCleanWindow(at: now) ? self : cleaned()
    }

    /// The app left the foreground; keeps the first timestamp until `came(at:)` clears it so consecutive
    /// inactive -> background transitions never extend a sitting.
    public mutating func left(at now: Date) {
        if leftAt == nil { leftAt = now }
    }

    /// Unfolds the rest of `part`'s asks in place.
    public mutating func showMore(_ part: OpeningPart) {
        showsMore.insert(part)
    }

    /// The app is in front again: true when the screen opened clean (the first time, or after `cleanAfter` away).
    @discardableResult
    public mutating func came(at now: Date) -> Bool {
        defer { leftAt = nil }
        if at != nil, leftAt == nil || isWithinCleanWindow(at: now) { return false }
        self = cleaned()
        (at, shownFrom) = (now, now)
        return true
    }

    /// Takes a read of the thread: the first after an opening sets its parts; a later one only brings what newly waits
    /// on him, so a fix or a decision shows at once and nothing he is answering moves.
    public mutating func take(_ read: ThreadRead, at now: Date) {
        guard let opening = read.opening else { return }
        guard hasRows else {
            greeting = opening.greeting
            parts = opening.parts.compactMap { part in
                let rows = CardRow.rows(of: part.refs.filter { read.ask($0)?.isAnswerable == true }, ask: read.ask)
                guard !rows.isEmpty else { return nil }
                return Part(
                    part: part.part, says: part.says, top: Array(rows.prefix(Self.cap)),
                    more: Array(rows.dropFirst(Self.cap)))
            }
            hasRows = true
            return
        }
        let shown = Set(parts.flatMap { $0.top + $0.more })
        let broughtRefs = Set(brought.map(\.ref))
        // Voices that come on a later read (a slow naming-queue read) still show once, in Life's questions.
        if !shown.contains(.voices), let questions = opening.parts.first(where: { $0.part == .questions }),
            questions.refs.contains(where: {
                read.ask($0)?.isAnswerable == true && read.ask($0)?.decision?.group == .voice
            })
        {
            let had = parts.first { $0.part == .questions }
            let part = Part(
                part: .questions, says: questions.says, top: (had?.top ?? []) + [.voices], more: had?.more ?? [])
            greeting = opening.greeting
            if let at = parts.firstIndex(where: { $0.part == .questions }) {
                parts[at] = part
            } else {
                parts.insert(part, at: parts.firstIndex { $0.part == .done } ?? parts.endIndex)
            }
        }
        // A your move card waits for the next opening's rows: brought, it sat under his ask (4 Dec 2026).
        brought += (opening.parts.first { $0.part == .now }?.refs ?? []).filter { ref in
            let ask = read.ask(ref)
            return !shown.contains(.ask(ref)) && !broughtRefs.contains(ref) && ask?.isAnswerable == true
                && ask?.decision?.group != .yourMove
        }.map { Brought(ref: $0, at: now) }
    }

    public func isShown(_ date: Date) -> Bool { shownFrom.map { !(date < $0) } ?? true }

    /// The first of the previous local day’s turns. The thread supplies instants oldest first, including late replies.
    public func earlierDay(of dates: [(at: Date, zone: String?)], calendar: Calendar) -> Date? {
        let earlier = dates.reversed().drop(while: { isShown($0.at) })
        guard let last = earlier.first else { return nil }
        let day = calendar.dayOf(last.at, zone: last.zone)
        return earlier.prefix { calendar.dayOf($0.at, zone: $0.zone) == day }.last?.at
    }

    /// A quoted question can name a day behind Show earlier.
    public mutating func reveal(_ date: Date, calendar: Calendar) {
        if !isShown(date) { shownFrom = calendar.startOfDay(for: date) }
    }

    /// Show earlier: one more day of `dates` shows.
    public mutating func showEarlier(of dates: [(at: Date, zone: String?)], calendar: Calendar) {
        if let day = earlierDay(of: dates, calendar: calendar) { shownFrom = day }
    }
}

/// A row of a list of asks: one ask by ref, or the one row every voice to name folds into (a voice never counts in the
/// badge); in an `items` block, also a matter by id.
public enum CardRow: Codable, Hashable, Sendable {
    case ask(String)
    case matter(String)
    case voices
    /// Two or more guessed people, confirmed one after the other (his pick of 5 Dec 2026).
    case people([String])

    /// `refs` as rows: every voice folded into one `voices` row and two or more guessed people into one `people` row,
    /// each where the first one stood; a ref `ask` lacks is kept (its row draws nothing until it reads).
    public static func rows(of refs: [String], ask: (String) -> ThreadCard?) -> [CardRow] {
        func group(_ ref: String) -> DecisionGroup? { ask(ref)?.decision?.group }
        // Only the open ones fold: a settled guess keeps its own row.
        let people = refs.filter { group($0) == .guessedPerson && ask($0)?.isAnswerable == true }
        return refs.reduce(into: []) { rows, ref in
            let row: CardRow =
                switch group(ref) {
                case .voice: .voices
                case .guessedPerson where people.count > 1 && people.contains(ref): .people(people)
                default: .ask(ref)
                }
            if !rows.contains(row) { rows.append(row) }
        }
    }

    /// An `items` block's refs as rows (`rows(of:)`), a ref that opens a whole matter (`LifeRefPage`) as a matter: an
    /// ending check's ref is its matter's id, so one the read holds stays an ask.
    public static func itemsRows(of refs: [String], ask: (String) -> ThreadCard?) -> [CardRow] {
        rows(of: refs, ask: ask).map { row in
            if case .ask(let ref) = row, LifeRefPage(ref, hasHeldAsk: ask(ref) != nil) == .matter {
                .matter(ref)
            } else {
                row
            }
        }
    }
}
