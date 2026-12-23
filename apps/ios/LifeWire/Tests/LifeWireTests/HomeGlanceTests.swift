import Foundation
import Testing
import Wire
@testable import LifeWire

@Suite("HomeGlance")
struct HomeGlanceTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let target = PairingTarget(origin: URL(string: "https://a.example")!, clientID: "c1")
    private func ago(_ minutes: Double) -> Date { now.addingTimeInterval(-minutes * 60) }
    private func ahead(_ minutes: Double) -> Date { now.addingTimeInterval(minutes * 60) }

    private func card(_ ref: String) -> HomeGlance.Card {
        .init(ref: ref, title: "Title \(ref)", face: .init(), link: nil)
    }

    private func copy(
        cards: [String]? = nil, read: Double = 0, event: HomeGlance.Event? = nil, eventRead: Double = 0,
        work: [String]? = nil, workRead: Double = 0
    ) -> HomeGlance {
        var glance = HomeGlance(for: target)
        if let cards { glance.cards = .init(readAt: ago(read), cards: cards.map(card)) }
        if let event { glance.nextEvent = .init(readAt: ago(eventRead), event: event) }
        if let work { glance.work = .init(readAt: ago(workRead), doing: work) }
        return glance
    }

    private func event(in minutes: Double, at location: String? = "12 Example Street") -> HomeGlance.Event {
        .init(title: "Piano lesson", startsAt: ahead(minutes), location: location)
    }

    // MARK: Order and count

    private func threadRead() throws -> ThreadRead {
        func ask(_ ref: String, state: String = "needs_you") -> String {
            #"{"kind":"ask","ref":"\#(ref)","state":"\#(state)","isOpen":true,"requestForOwner":{"ref":"\#(ref)","cardVersion":"v","group":"agent question","title":"\#(ref)","question":"Q","asker":"Life","options":[],"clips":[],"likelyPeople":[],"links":[]}}"#
        }
        let text = """
            {"items":[\(ask("dec_a")),\(ask("dec_b")),\(ask("dec_c")),\(ask("dec_later", state: "later")),\(ask("dec_q"))],
            "opening":{"greeting":"Hi","parts":[
            {"part":"now","says":"","refs":["dec_c","dec_later","dec_a","dec_b"]},
            {"part":"questions","says":"","refs":["dec_q"]}]}}
            """
        return try ThreadRead.parsed(text)
    }

    @Test("the cards keep Life's order, and only those that wait on him now, less the ones he dealt with here")
    func ordersAsLife() throws {
        let read = try threadRead()
        let all = HomeGlance.waiting(in: read, isGone: { _ in false }, make: { card($0.ref) })
        #expect(all.map(\.ref) == ["dec_c", "dec_a", "dec_b"])
        let left = HomeGlance.waiting(in: read, isGone: { $0.ref == "dec_c" }, make: { card($0.ref) })
        #expect(left.map(\.ref) == ["dec_a", "dec_b"])
    }

    @Test("the count holds every card, though only the first few are kept")
    func countsTheRest() {
        let shown = copy(cards: ["a", "b", "c", "d", "e", "f"]).shown(at: now)
        #expect(shown.lead == .card(card("a")))
        #expect(shown.cards.map(\.ref) == ["b", "c", "d"])
        #expect(shown.waiting == 5)
    }

    // MARK: The event

    @Test("an event with a place leads from an hour before it starts until it starts, and the cards still count")
    func eventLeadsInItsLastHour() {
        let glance = copy(cards: ["a", "b"], event: event(in: 60))
        #expect(glance.shown(at: now.addingTimeInterval(-1)).lead == .card(card("a")))
        #expect(glance.shown(at: now.addingTimeInterval(-1)).event != nil)
        let leading = glance.shown(at: now)
        #expect(leading.lead == .event(event(in: 60)))
        #expect(leading.waiting == 2)
        #expect(leading.cards.map(\.ref) == ["a", "b"])
        #expect(leading.event == nil)
        #expect(glance.shown(at: ahead(60).addingTimeInterval(-1)).lead == .event(event(in: 60)))
        let started = glance.shown(at: ahead(60))
        #expect(started.event == nil)
        #expect(started.lead == .card(card("a")))
    }

    @Test(
        "an event on the web, or nowhere, never leads",
        arguments: [
            nil, "", "https://meet.example.com/abc", "Join: https://meet.example.com/abc", "meet.example.com/abc",
            "zoom.example", "Microsoft Teams Meeting", "Zoom", "google meet", " Zoom Meeting ",
        ])
    func onlyAPlaceLeads(location: String?) {
        let glance = copy(cards: [], event: event(in: 30, at: location))
        #expect(glance.shown(at: now).lead == .nothingWaiting)
        #expect(glance.shown(at: now).event?.place == nil)
        #expect(glance.shown(at: now).event?.directionsURL == nil)
    }

    @Test(
        "a place is one line, and the way to it opens in Maps",
        arguments: ["12 Example Street\nSampleville", "St.Example", "Zoom Café", "Room 4, Microsoft Teams Meeting"])
    func placeOnOneLine(location: String) throws {
        let event = event(in: 30, at: location)
        let place = try #require(event.place)
        #expect(!place.contains("\n"))
        let url = try #require(event.directionsURL)
        #expect(url.host() == "maps.apple.com")
        #expect(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value == place)
    }

    @Test("an event tomorrow says so")
    func eventDay() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let locale = Locale(identifier: "en_GB")
        let evening = try #require(calendar.date(from: DateComponents(year: 2031, month: 3, day: 10, hour: 20)))
        let late = HomeGlance.Event(title: "T", startsAt: evening.addingTimeInterval(3600), location: nil)
        let next = HomeGlance.Event(title: "T", startsAt: evening.addingTimeInterval(14 * 3600), location: nil)
        #expect(late.when(now: evening, calendar: calendar, locale: locale) == "21:00")
        #expect(next.when(now: evening, calendar: calendar, locale: locale) == "tomorrow 10:00")
        #expect(late.line(now: evening, calendar: calendar, locale: locale) == "T at 21:00")
        #expect(next.line(now: evening, calendar: calendar, locale: locale) == "T, tomorrow 10:00")
    }

    // MARK: Age

    @Test("the cards show plainly under an hour, with their time from an hour, and not at all from twelve hours")
    func cardsAge() {
        #expect(copy(cards: ["a"], read: 59.9).shown(at: now).asOf == nil)
        let aged = copy(cards: ["a"], read: 60).shown(at: now)
        #expect(aged.lead == .card(card("a")))
        #expect(aged.asOf == ago(60))
        #expect(copy(cards: ["a"], read: 12 * 60 - 0.1).shown(at: now).lead == .card(card("a")))
        #expect(copy(cards: ["a"], read: 12 * 60).shown(at: now) == .init(lead: .catchUp))
    }

    @Test("nothing waiting is never claimed from an old read without its time, nor before any read")
    func nothingWaitingAges() {
        #expect(copy(cards: []).shown(at: now) == .init(lead: .nothingWaiting))
        #expect(copy(cards: [], read: 90).shown(at: now).asOf == ago(90))
        #expect(copy(cards: [], read: 12 * 60).shown(at: now).lead == .catchUp)
        #expect(copy().shown(at: now).lead == .catchUp)
        #expect(copy(work: ["Booking"]).shown(at: now) == .init(lead: .catchUp))
    }

    @Test("each part ages by its own read")
    func partsAgeApart() {
        // Recent cards never lend their freshness to an old event or old work.
        let shown = copy(cards: ["a"], event: event(in: 300), eventRead: 90, work: ["Booking"], workRead: 90)
            .shown(at: now)
        #expect(shown.asOf == nil)
        #expect(shown.event == nil)
        #expect(shown.work.isEmpty)
        // Read together, an old event stands under the lead's "As of"; work never does.
        let together = copy(
            cards: ["a"], read: 90, event: event(in: 300), eventRead: 90, work: ["Booking"], workRead: 90
        )
        .shown(at: now)
        #expect(together.asOf == ago(90))
        #expect(together.event != nil)
        #expect(together.work.isEmpty)
        // An event leads by its own read, and doesn't vouch for older cards.
        let leading = copy(cards: ["a"], read: 90, event: event(in: 30)).shown(at: now)
        #expect(leading.asOf == nil)
        #expect(leading.waiting == 0)
        #expect(leading.cards.isEmpty)
        #expect(copy(cards: ["a"], event: event(in: 30), eventRead: 12 * 60).shown(at: now).lead == .card(card("a")))
    }

    // MARK: The timeline

    @Test("what shows only changes at the times listed")
    func changesAreListed() {
        let glance = copy(cards: ["a"], read: 5, event: event(in: 200), eventRead: 20, work: ["Booking"], workRead: 1)
        let changes = glance.changes(after: now)
        #expect(changes == changes.sorted())
        #expect(changes.allSatisfy { $0 > now })
        var (from, shown) = (now, glance.shown(at: now))
        for change in changes {
            #expect(glance.shown(at: change.addingTimeInterval(-1)) == shown, "between \(from) and \(change)")
            (from, shown) = (change, glance.shown(at: change))
        }
    }

    @Test("it looks again just before the oldest part shown would age, and not once it has")
    func looksAgain() {
        let glance = copy(cards: ["a"], read: 5, event: event(in: 200), eventRead: 20)
        #expect(glance.looksAgain(after: now) == ahead(30))
        // An event that isn't shown is no reason to look again.
        #expect(copy(cards: ["a"], read: 5, event: event(in: -5), eventRead: 20).looksAgain(after: now) == ahead(45))
        #expect(copy(cards: ["a"], read: 90).looksAgain(after: now) == nil)
    }

    // MARK: What is kept

    @Test("another pairing's copy is told apart, and a copy survives being written")
    func pairing() throws {
        let glance = copy(cards: ["a"], event: event(in: 30), work: ["Booking"])
        #expect(glance.isFrom(target))
        #expect(!glance.isFrom(PairingTarget(origin: target.origin, clientID: "c2")))
        #expect(!glance.isFrom(PairingTarget(origin: URL(string: "https://b.example")!, clientID: "c1")))
        #expect(!glance.isFrom(nil))
        #expect(try JSONDecoder().decode(HomeGlance.self, from: JSONEncoder().encode(glance)) == glance)
    }

    @Test("the same read again is worth writing only once five minutes newer")
    func worthKeeping() {
        let kept = copy(cards: ["a"], read: 5, event: event(in: 30), eventRead: 5)
        #expect(!copy(cards: ["a"], read: 1, event: event(in: 30), eventRead: 5).isWorthKeeping(over: kept))
        #expect(copy(cards: ["a"], read: 0, event: event(in: 30), eventRead: 5).isWorthKeeping(over: kept))
        #expect(copy(cards: ["a"], read: 5, event: event(in: 40), eventRead: 5).isWorthKeeping(over: kept))
        #expect(copy(cards: ["b"], read: 5, event: event(in: 30), eventRead: 5).isWorthKeeping(over: kept))
        #expect(copy(cards: ["a"], read: 5).isWorthKeeping(over: nil))
    }

    @Test("a draft keeps its first words only, on one line")
    func draftIsClipped() throws {
        let long = String(repeating: "word ", count: 100)
        let card = HomeGlance.Card(
            ref: "a", title: "T", face: .init(), link: nil, hasDraft: true, draft: "One\ntwo \(long)")
        let draft = try #require(card.draft)
        #expect(draft.count <= HomeGlance.draftKept)
        #expect(draft.hasPrefix("One two word"))
        #expect(HomeGlance.Card(ref: "a", title: "T", face: .init(), link: nil, draft: " ").draft == nil)
    }
}
