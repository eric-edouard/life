import Foundation

/// What Life's Home Screen widget draws: a copy the app writes after its reads and the widget only shows, so the widget
/// never asks Life anything. Each part keeps the time of its own last good read, and `shown(at:)` says what may still be
/// shown at a given time, so nothing old ever reads as current.
public struct HomeGlance: Codable, Sendable, Equatable {
    /// An event with a place leads this long before it starts.
    public static let eventLeads: TimeInterval = 60 * 60
    /// From this age on, a part is shown with the time it was read.
    public static let staleAfter: TimeInterval = 60 * 60
    /// From this age on, a part is not shown at all.
    public static let droppedAfter: TimeInterval = 12 * 60 * 60
    /// The widget looks for a newer copy this long after a part's read, just before it would age.
    public static let looksAgainAfter: TimeInterval = 50 * 60
    /// The most cards kept: the one that leads and the rows under it.
    public static let cardsKept = 4
    /// The most characters of a draft kept.
    public static let draftKept = 200

    /// One card that waits on him.
    public struct Card: Codable, Sendable, Equatable, Identifiable {
        /// What stands for it: a person's face with the app the draft goes through, else that app, else an icon.
        public struct Face: Codable, Sendable, Equatable {
            public let name: String?
            /// An organization's picture is a rounded square, anyone else's round.
            public let isOrganization: Bool
            /// Only while the picture is on this phone.
            public let pictureID: String?
            public let network: String?
            public let icon: String?

            public init(
                name: String? = nil, isOrganization: Bool = false, pictureID: String? = nil, network: String? = nil,
                icon: String? = nil
            ) {
                (self.name, self.isOrganization, self.pictureID, self.network, self.icon) = (
                    name, isOrganization, pictureID, network, icon
                )
            }
        }

        public let ref: String
        public let title: String
        public let face: Face
        /// Opens the card in the app, for the Life it was read from only.
        public let link: URL?
        public let hasDraft: Bool
        /// The draft's first words, when it has any.
        public let draft: String?
        public let deadline: Date?
        /// Whether the app would offer Later on it.
        public let canWait: Bool

        public var id: String { ref }

        public init(
            ref: String, title: String, face: Face, link: URL?, hasDraft: Bool = false, draft: String? = nil,
            deadline: Date? = nil, canWait: Bool = false
        ) {
            (self.ref, self.title, self.face, self.link) = (ref, title, face, link)
            (self.hasDraft, self.deadline, self.canWait) = (hasDraft, deadline, canWait)
            self.draft = draft?.wordsOrNil.map { OwnerRequestNotification.clipped($0, to: HomeGlance.draftKept) }
        }
    }

    /// The cards waiting on him, in Life's order.
    public struct Cards: Codable, Sendable, Equatable {
        public let readAt: Date
        public let count: Int
        public let first: [Card]

        public init(readAt: Date, cards: [Card]) {
            (self.readAt, count, first) = (readAt, cards.count, Array(cards.prefix(HomeGlance.cardsKept)))
        }
    }

    public struct Event: Codable, Sendable, Equatable {
        public let title: String
        public let startsAt: Date
        /// Where to go; nil for a link, or when the event says nothing.
        public let place: String?

        public init(title: String, startsAt: Date, location: String?) {
            (self.title, self.startsAt) = (title, startsAt)
            let place = location.map { OwnerRequestNotification.clipped($0, to: 120) }?.wordsOrNil
            self.place = place.flatMap { Self.isLink($0) ? nil : $0 }
        }

        /// What calendars write for a meeting online, in place of its address.
        private static let onlineLabels: Set = [
            "google meet", "microsoft teams", "microsoft teams meeting", "zoom", "zoom meeting",
        ]

        /// A meeting on the web: its address, with or without its scheme ("https://…", "meet.example.com/abc"), or a
        /// calendar's own label for one.
        static func isLink(_ location: String) -> Bool {
            onlineLabels.contains(location.lowercased()) || location.contains("://")
                || location.wholeMatch(of: #/\S+\.[a-z]{2,}(/\S*)?/#) != nil
        }

        /// Apple Calendar on its day: Calendar opens no event by another app's id.
        public var calendarURL: URL? { URL(string: "calshow:\(Int(startsAt.timeIntervalSinceReferenceDate))") }

        /// The way to its place in Apple Maps.
        public var directionsURL: URL? {
            guard let place else { return nil }
            var maps = URLComponents(string: "https://maps.apple.com/")
            maps?.queryItems = [URLQueryItem(name: "daddr", value: place)]
            return maps?.url
        }

        /// "19:30" today, "tomorrow 9:00" after.
        public func when(now: Date, calendar: Calendar = .current, locale: Locale = .current) -> String {
            calendar.isDate(startsAt, inSameDayAs: now)
                ? time(calendar: calendar, locale: locale)
                : LaterWords.back(startsAt, now: now, calendar: calendar, locale: locale)
        }

        /// "Piano lesson at 19:30", "Piano lesson, tomorrow 9:00".
        public func line(now: Date, calendar: Calendar = .current, locale: Locale = .current) -> String {
            title + (calendar.isDate(startsAt, inSameDayAs: now) ? " at " : ", ")
                + when(now: now, calendar: calendar, locale: locale)
        }

        public func time(calendar: Calendar = .current, locale: Locale = .current) -> String {
            startsAt.formatted(Date.FormatStyle(locale: locale, timeZone: calendar.timeZone).hour().minute())
        }
    }

    /// The calendar's answer: `event` is nil when none is coming.
    public struct NextEvent: Codable, Sendable, Equatable {
        public let readAt: Date
        public let event: Event?
        public init(readAt: Date, event: Event?) { (self.readAt, self.event) = (readAt, event) }
    }

    /// What Life's agents are doing, one line each.
    public struct Work: Codable, Sendable, Equatable {
        public let readAt: Date
        public let doing: [String]
        public init(readAt: Date, doing: [String]) { (self.readAt, self.doing) = (readAt, doing) }
    }

    /// The pairing it was read under (`PairingStamp`).
    public let origin: String
    public let clientID: String?
    public var cards: Cards?
    public var nextEvent: NextEvent?
    public var work: Work?

    /// Nothing read yet from `target`.
    public init(for target: PairingTarget) {
        (origin, clientID) = (target.origin.absoluteString, target.clientID)
    }

    /// Whether it was read from `target`: another Life's copy is never shown nor added to.
    public func isFrom(_ target: PairingTarget) -> Bool {
        PairingStamp(life: origin, client: clientID).matches(target)
    }

    /// Whether it says more than `kept`: other content, or a part read at least five minutes later. A look every few
    /// seconds that finds the same is not worth writing.
    public func isWorthKeeping(over kept: Self?) -> Bool {
        guard let kept, cards?.count == kept.cards?.count, cards?.first == kept.cards?.first,
            nextEvent?.event == kept.nextEvent?.event, work?.doing == kept.work?.doing
        else { return true }
        let isLater = { (read: Date?, last: Date?) in
            guard let read else { return false }
            return last.map { read.timeIntervalSince($0) >= 5 * 60 } ?? true
        }
        return isLater(cards?.readAt, kept.cards?.readAt) || isLater(nextEvent?.readAt, kept.nextEvent?.readAt)
            || isLater(work?.readAt, kept.work?.readAt)
    }

    /// Whether the widget, last drawn from `drawn`, is worth one of its few reloads: this shows something else now, or
    /// that copy is about to age, or has, and this one isn't. Work under way changes by the minute and is no reason: it
    /// comes along with the rest, or on the widget's own next look.
    func isNews(over drawn: Self?, at now: Date) -> Bool {
        guard let drawn else { return true }
        var (new, old) = (shown(at: now), drawn.shown(at: now))
        (new.work, old.work) = ([], [])
        return new != old || (drawn.looksAgain(after: now) == nil && looksAgain(after: now) != nil)
    }

    // MARK: What shows

    /// What the widget shows at one time, before each size takes what fits.
    public struct Shown: Sendable, Equatable {
        public enum Lead: Sendable, Equatable {
            case card(Card)
            case event(Event)
            case nothingWaiting
            /// Nothing here is recent enough to say anything.
            case catchUp
        }
        public let lead: Lead
        /// The cards after the lead, in Life's order.
        public var cards: [Card] = []
        /// How many cards wait besides the lead, more than `cards` may hold.
        public var waiting = 0
        /// The next event, when it doesn't lead.
        public var event: Event?
        public var work: [String] = []
        /// When the lead was read, once that is too long ago to go unsaid.
        public var asOf: Date?

        /// Before the first copy, or when it can't be read.
        public static let nothingRead = Self(lead: .catchUp)
    }

    public func shown(at now: Date) -> Shown {
        if let nextEvent, let event = nextEvent.event, leads(event, at: now), !isDropped(nextEvent.readAt, at: now) {
            let asOf = staleSince(nextEvent.readAt, at: now)
            let cards = cards.flatMap { isSayable($0.readAt, beside: asOf, at: now) ? $0 : nil }
            return Shown(
                lead: .event(event), cards: cards?.first ?? [], waiting: cards?.count ?? 0, work: work(at: now),
                asOf: asOf)
        }
        guard let cards, !isDropped(cards.readAt, at: now) else { return Shown(lead: .catchUp) }
        let asOf = staleSince(cards.readAt, at: now)
        return Shown(
            lead: cards.first.first.map(Shown.Lead.card) ?? .nothingWaiting, cards: Array(cards.first.dropFirst()),
            waiting: max(cards.count - 1, 0), event: coming(beside: asOf, at: now),
            work: work(at: now), asOf: asOf)
    }

    /// The times after `now` at which what shows changes by itself: a part ages, an event leads or starts, the day turns
    /// ("tomorrow" is today).
    public func changes(after now: Date, calendar: Calendar = .current) -> [Date] {
        let reads = [cards?.readAt, nextEvent?.readAt, work?.readAt].compactMap(\.self)
        var dates = reads.flatMap {
            [$0.addingTimeInterval(Self.staleAfter), $0.addingTimeInterval(Self.droppedAfter)]
        }
        if let event = nextEvent?.event {
            dates += [event.startsAt.addingTimeInterval(-Self.eventLeads), event.startsAt]
        }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) {
            dates.append(tomorrow)
        }
        return Set(dates).filter { $0 > now }.sorted()
    }

    /// When the widget looks for a newer copy: just before the oldest part shown would age. Nil once it has: the app then
    /// says when there is something newer.
    public func looksAgain(after now: Date) -> Date? {
        let shown = shown(at: now)
        var reads = [cards?.readAt]
        if shown.event != nil { reads.append(nextEvent?.readAt) }
        if case .event = shown.lead { reads.append(nextEvent?.readAt) }
        if !shown.work.isEmpty { reads.append(work?.readAt) }
        return reads.compactMap { $0?.addingTimeInterval(Self.looksAgainAfter) }.filter { $0 > now }.min()
    }

    private func leads(_ event: Event, at now: Date) -> Bool {
        event.place != nil && event.startsAt > now && event.startsAt.timeIntervalSince(now) <= Self.eventLeads
    }

    private func coming(beside asOf: Date?, at now: Date) -> Event? {
        guard let nextEvent, let event = nextEvent.event, event.startsAt > now,
            isSayable(nextEvent.readAt, beside: asOf, at: now)
        else { return nil }
        return event
    }

    /// Work under way changes by the minute: never shown from an old read.
    private func work(at now: Date) -> [String] {
        guard let work, staleSince(work.readAt, at: now) == nil else { return [] }
        return work.doing
    }

    /// Whether a part beside the lead may show: read recently, or as recently as the time the lead says ("As of 14:10").
    private func isSayable(_ readAt: Date, beside asOf: Date?, at now: Date) -> Bool {
        if staleSince(readAt, at: now) == nil { return true }
        guard let asOf else { return false }
        return readAt.timeIntervalSince(asOf) > -60 && !isDropped(readAt, at: now)
    }

    private func staleSince(_ readAt: Date, at now: Date) -> Date? {
        now.timeIntervalSince(readAt) >= Self.staleAfter ? readAt : nil
    }

    private func isDropped(_ readAt: Date, at now: Date) -> Bool {
        now.timeIntervalSince(readAt) >= Self.droppedAfter
    }
}

extension HomeGlance {
    /// The cards that wait on him in a thread read, soonest deadline first and else as the thread has them, less those
    /// `isGone` says he has dealt with here: `make` draws each.
    public static func waiting(
        in read: ThreadRead, isGone: (RequestThreadItem) -> Bool, make: (RequestForOwner) -> Card
    ) -> [Card] {
        read.waiting.filter { !isGone($0) }.compactMap(\.requestForOwner)
            .sorted { ($0.deadline ?? .distantFuture) < ($1.deadline ?? .distantFuture) }
            .map(make)
    }
}
