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

/// The opening screen (the app v4 prototype, his yes of 26 Nov 2026). At launch, or back after `cleanAfter` or more in the
/// background, the thread opens clean: his greeting, what is broken (never capped), then at most `cap` asks that block
/// him (Life's `openingAsks`, in his inbox's order) and a pill for the rest; his badge counts those and what is broken (`ThreadRead.blocking`). What came
/// before is one Show earlier away, a day at a time, and an earlier opening's greeting stays only as its time. Back
/// sooner, nothing changes. Held for the launch only, never stored.
public struct OpeningScreen: Equatable, Sendable {
    public static let cleanAfter: TimeInterval = 5 * 60
    public static let cap = 3
    /// The one row every voice to name folds into (never a real ask's ref): right after `top` (above "N more", owner's
    /// yes of 2 Dec 2026); a voice still never blocks or counts in the badge.
    public static let voices = "voices"

    /// When the screen last opened clean: the greeting's time. Nil until the first opening.
    public private(set) var at: Date?
    /// This launch's earlier openings, oldest first: their greetings, kept only as their time.
    public private(set) var earlierGreetings: [Date] = []
    /// From when the thread shows; Show earlier moves it back a day at a time.
    public private(set) var shownFrom: Date?
    /// The rows of this opening, as refs: they keep their place while he answers them (each row shows its own state).
    public private(set) var broken: [String] = []
    public private(set) var top: [String] = []
    public private(set) var more: [String] = []
    /// The asks Life brought since the opening (an ask new to `openingAsks` in a later read, never a your move card), each with when it came:
    /// the newest shows unfolded at the bottom of the thread, led by its context (the prototype's `bring`).
    public private(set) var brought: [Brought] = []
    public struct Brought: Equatable, Sendable {
        public let ref: String
        public let at: Date
    }
    private var hasRows = false
    private var leftAt: Date?

    public init() {}

    /// The app went to the background.
    public mutating func left(at now: Date) { leftAt = now }

    /// The app is in front again: true when the screen opened clean (the first time, or after `cleanAfter` away).
    @discardableResult
    public mutating func came(at now: Date) -> Bool {
        defer { leftAt = nil }
        if at != nil, leftAt.map({ now.timeIntervalSince($0) < Self.cleanAfter }) ?? true { return false }
        if let at { earlierGreetings.append(at) }
        (at, shownFrom, hasRows) = (now, now, false)
        (broken, top, more, brought) = ([], [], [], [])
        return true
    }

    /// Takes a read of the thread: the first after an opening sets its rows; a later one only adds what broke since and
    /// the asks Life brings, so a fix or a new ask shows at once and nothing he is answering moves.
    public mutating func take(_ read: ThreadRead, at now: Date) {
        let fixes = read.broken.map(\.ref)
        guard hasRows else {
            let asks = read.openingAsks.filter { read.ask($0)?.isAnswerable == true }
            (broken, top, more) = (fixes, Array(asks.prefix(Self.cap)), Array(asks.dropFirst(Self.cap)))
            if !read.voices.isEmpty { top.append(Self.voices) }
            hasRows = true
            return
        }
        var shown = Set(broken + top + more + brought.map(\.ref))
        if !read.voices.isEmpty, !shown.contains(Self.voices) {
            top.append(Self.voices)
            shown.insert(Self.voices)
        }
        // A fix that breaks mid-sitting comes like an ask: unfolded at the bottom, led by what broke (the prototype's login).
        brought += fixes.filter { !shown.contains($0) }.map { Brought(ref: $0, at: now) }
        shown.formUnion(brought.map(\.ref))
        // A your move card waits for the next opening's rows: brought, it sat under his ask (4 Dec 2026).
        brought += read.openingAsks.filter { ref in
            let ask = read.ask(ref)
            return !shown.contains(ref) && ask?.isAnswerable == true && ask?.check?.group != .yourMove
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
