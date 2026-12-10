@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing

private let t0 = Date(timeIntervalSince1970: 1_795_111_200)
private let minute: TimeInterval = 60

/// A first page: `refs` as its asks, `opening` the refs of what waits on him now, `questions` Life's questions.
private func read(
    _ refs: [(String, String)], opening: [String], questions: [String] = [],
    state: (String) -> String = { _ in "needs_you" }
) throws -> ThreadRead {
    let items = refs.map { ref, group in
        #"{"kind":"ask","ref":"\#(ref)","state":"\#(state(ref))","isOpen":\#(state(ref) != "settled"),"decision":{"ref":"\#(ref)","cardVersion":"0000000000000000","group":"\#(group)","title":"T","question":"Q","asker":"Life","options":[],"clips":[],"likelyPeople":[],"links":[]}}"#
    }
    func part(_ name: String, _ refs: [String]) -> String {
        #"{"part":"\#(name)","says":"\#(name)","refs":[\#(refs.map { #""\#($0)""# }.joined(separator: ","))]}"#
    }
    // As Life sends it: an empty part left out, and with none, nothing waits.
    let parts = [("now", opening), ("questions", questions)].filter { !$0.1.isEmpty }.map(part)
    let greeting = parts.isEmpty ? "Hi Kit! Nothing's waiting on you." : "Hi Kit!"
    return try ThreadRead.parsed(
        #"{"opening":{"greeting":"\#(greeting)","asks":[],"parts":[\#(parts.joined(separator: ","))]},"items":[\#(items.joined(separator: ","))]}"#
    )
}

private extension OpeningScreen {
    func rows(_ part: OpeningPart) -> (top: [String], more: [String]) {
        let names = { (rows: [CardRow]) in
            rows.map { row in
                switch row {
                case .ask(let ref), .matter(let ref): ref
                case .voices: "voices"
                case .people(let refs): "people " + refs.joined(separator: " ")
                }
            }
        }
        return parts.first { $0.part == part }.map { (names($0.top), names($0.more)) } ?? ([], [])
    }
}

@Test func theScreenOpensCleanAtLaunchAndAfterFiveMinutesAwayButNotSooner() {
    var o = OpeningScreen()
    let atLaunch = o.came(at: t0)
    // Inactive and back (a notification pulled down): nothing changes.
    let inactive = o.came(at: t0 + minute)
    o.left(at: t0 + 2 * minute)
    let sooner = o.came(at: t0 + 6 * minute)
    #expect(atLaunch && !inactive && !sooner && o.at == t0)
    o.left(at: t0 + 10 * minute)
    let later = o.came(at: t0 + 15 * minute)
    #expect(later)
    #expect(o.at == t0 + 15 * minute && o.earlierGreetings == [t0])
}

@Test func eachPartShowsThreeAsksInLifesOrderAndTheRestBehindItsPill() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    let page = try read(
        [
            ("fix:a", "fix"), ("d1", "agent question"), ("d2", "agent question"), ("d3", "agent question"),
            ("d4", "agent question"), ("d5", "agent question"), ("d6", "agent question"), ("g1", "guessed person"),
        ],
        opening: ["fix:a", "d5", "d1", "d6", "d2", "d3", "d4"], questions: ["g1"],
        state: { $0 == "d6" ? "later" : "needs_you" })
    o.take(page, at: .now)
    // Life's order, an ask his Later holds left out; each part with Life's line.
    #expect(o.greeting == "Hi Kit!" && o.parts.map(\.says) == ["now", "questions"])
    #expect(o.rows(.now).top == ["fix:a", "d5", "d1"] && o.rows(.now).more == ["d2", "d3", "d4"])
    #expect(o.rows(.questions).top == ["g1"])
}

@Test func rowsKeepTheirPlaceWhileHeAnswersAndANewFixShowsAtOnce() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    o.take(try read([("d1", "agent question"), ("d2", "agent question")], opening: ["d1", "d2"]), at: .now)
    // d1 answered: it leaves Life's opening, its row stays; LINE breaks meanwhile: its fix is brought, once.
    o.take(
        try read(
            [("fix:line", "fix"), ("d1", "agent question"), ("d2", "agent question")], opening: ["fix:line", "d2"]),
        at: t0)
    #expect(o.rows(.now).top == ["d1", "d2"] && o.brought == [.init(ref: "fix:line", at: t0)])
    // A new ask: Life brings it to the bottom, once.
    o.take(try read([("d2", "agent question"), ("d3", "agent question")], opening: ["d2", "d3"]), at: t0)
    o.take(try read([("d2", "agent question"), ("d3", "agent question")], opening: ["d2", "d3"]), at: t0)
    #expect(o.brought.map(\.ref) == ["fix:line", "d3"])
    // The next opening starts over from Life's read.
    o.left(at: t0 + minute)
    o.came(at: t0 + 7 * minute)
    o.take(try read([("d2", "agent question")], opening: ["d2"]), at: .now)
    #expect(o.rows(.now).top == ["d2"] && o.brought.isEmpty)
}

// Regression case home-lost-your-move (4 Dec 2026): a your move card opens his screen, but is never brought under his ask.
@Test func aYourMoveCardOpensTheScreenButIsNeverBrought() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    o.take(try read([("move:m1/step", "your move"), ("d1", "agent question")], opening: ["move:m1/step"]), at: t0)
    #expect(o.rows(.now).top == ["move:m1/step"])
    o.take(
        try read(
            [("move:m1/step", "your move"), ("move:m2/step", "your move"), ("d1", "agent question")],
            opening: ["move:m1/step", "move:m2/step", "d1"]), at: t0 + minute)
    #expect(o.brought.map(\.ref) == ["d1"])
}

@Test func showEarlierBringsBackTheThreadADayAtATime() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let day: TimeInterval = 86_400
    let dates = [t0 - 3 * day, t0 - day - 3600, t0 - day, t0 - 600, t0 + minute]
    var o = OpeningScreen()
    let beforeAny = o.isShown(t0 - 9 * day)
    var counts: [Int] = []
    o.came(at: t0)
    for _ in 0..<4 {
        let shown = o
        counts.append(dates.filter { shown.isShown($0) }.count)
        o.showEarlier(of: dates.map { ($0, nil) }, calendar: calendar)
    }
    // Thursday's own earlier entry, then Wednesday's two, then Monday's.
    #expect(beforeAny && counts == [1, 2, 4, 5])
    #expect(o.earlierDay(of: dates.map { ($0, nil) }, calendar: calendar) == nil)
}

@Test func voicesFoldIntoOneRowOfLifesQuestionsAndArriveLate() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    o.take(
        try read(
            [("d1", "agent question"), ("g1", "guessed person"), ("v1", "voice"), ("v2", "voice")], opening: ["d1"],
            questions: ["g1", "v1", "v2"]), at: .now)
    #expect(o.rows(.now).top == ["d1"] && o.rows(.questions).top == ["g1", "voices"])

    // Voices arriving on a subsequent read (e.g. after a slow naming-queue read) still appear once.
    var late = OpeningScreen()
    late.came(at: t0)
    late.take(try read([], opening: []), at: t0)
    #expect(late.parts.isEmpty && late.greeting == "Hi Kit! Nothing's waiting on you.")
    late.take(try read([("v1", "voice")], opening: [], questions: ["v1"]), at: t0 + minute)
    // Something waits now: the greeting no longer says nothing does.
    #expect(late.rows(.questions).top == ["voices"] && late.greeting == "Hi Kit!")
    late.take(
        try read([("v1", "voice"), ("v2", "voice")], opening: [], questions: ["v1", "v2"]), at: t0 + 2 * minute)
    #expect(late.rows(.questions).top == ["voices"] && late.brought.isEmpty)
}

@Test func twoOrMoreGuessedPeopleFoldIntoOneRowWhereTheFirstStood() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    o.take(
        try read(
            [("n1", "name"), ("g1", "guessed person"), ("v1", "voice"), ("g2", "guessed person")], opening: [],
            questions: ["n1", "g1", "v1", "g2"]), at: .now)
    #expect(o.rows(.questions).top == ["n1", "people g1 g2", "voices"])
    // One alone stays its own row.
    let one = CardRow.rows(of: ["g1"], ask: try read([("g1", "guessed person")], opening: []).ask)
    #expect(one == [.ask("g1")])
}

/// Regression items-block-draws-matters (#2750): an `items` block's matter drew nothing, its ref being no ask the read holds.
@Test func itemsBlockDrawsMatters() throws {
    let wire = try JSONSerialization.jsonObject(with: Data(try wireText("life/ask_blocks.json").utf8)) as? [String: Any]
    let body = try #require((wire?["items"] as? [String: Any])?["body"] as? [String])
    let json = try JSONSerialization.data(
        withJSONObject: body + [
            "life:matter_0a1b2c3d4e5f", "life:matter_aaaaaaaaaaaa", "life:entry_0a1b2c3d4e5f",
            "life:matter_0a1b2c3d4e5f/thread",
        ])
    guard case .items(let refs) = LifeBlock(kind: "items", json: json) else { throw CancellationError() }
    // An ending check's ref is its matter's id: one the read holds stays its ask. A to-do item's key opens its
    // matter; a matter's thread is no matter.
    let held = try read([("matter_aaaaaaaaaaaa", "ending")], opening: ["matter_aaaaaaaaaaaa"])
    #expect(
        CardRow.itemsRows(of: refs, ask: held.ask) == [
            .ask("move:matter_0a1b2c3d4e5f/obs_0a1b2c3d4e5f"), .matter("matter_0a1b2c3d4e5f"),
            .ask("matter_aaaaaaaaaaaa"), .matter("entry_0a1b2c3d4e5f"), .ask("matter_0a1b2c3d4e5f/thread"),
        ])
    // Elsewhere a list is of asks only.
    #expect(CardRow.rows(of: ["matter_0a1b2c3d4e5f"], ask: held.ask) == [.ask("matter_0a1b2c3d4e5f")])
}

@Test func aQuotedQuestionRevealsItsHiddenDay() {
    let calendar = Calendar(identifier: .gregorian)
    let origin = t0 - 3 * 86_400
    var opening = OpeningScreen()
    opening.came(at: t0)
    #expect(!opening.isShown(origin))
    opening.reveal(origin, calendar: calendar)
    #expect(opening.isShown(origin))
    #expect(opening.shownFrom == calendar.startOfDay(for: origin))
}

@Test func earlierTurnsUseTheirRecordedCivilDayAcrossTravel() throws {
    let calendar = Calendar(identifier: .gregorian).atZone("Europe/Paris")
    let beforeMidnight = try Date("2026-05-07T16:50:00Z", strategy: .iso8601)
    let afterMidnight = beforeMidnight + 20 * minute
    let inParis = afterMidnight + 12 * 3600
    let dates = [(beforeMidnight, "Asia/Bangkok"), (afterMidnight, "Asia/Bangkok"), (inParis, "Europe/Paris")]
    var opening = OpeningScreen()
    opening.came(at: inParis + 3600)
    opening.showEarlier(of: dates, calendar: calendar)
    #expect(!opening.isShown(beforeMidnight))
    #expect(opening.isShown(afterMidnight) && opening.isShown(inParis))
    #expect(calendar.dayOf(afterMidnight, zone: nil) != calendar.dayOf(afterMidnight, zone: "Asia/Bangkok"))
    #expect(calendar.dayOf(afterMidnight, zone: "missing/zone") == calendar.dayOf(afterMidnight))
}

@Test func theTimelineDrawsTheSittingAroundTheOpeningWithWhatLifeBroughtBetweenTurns() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    o.take(try read([("d1", "agent question")], opening: ["d1"]), at: t0)
    o.take(try read([("d1", "agent question"), ("d2", "agent question")], opening: ["d1", "d2"]), at: t0 + 2 * minute)
    let before = ThreadEntry(id: UUID(), at: t0 - 60 * minute, words: "Before", key: "", phase: .answered)
    let first = ThreadEntry(id: UUID(), at: t0 + minute, words: "First", key: "", phase: .answered)
    let second = ThreadEntry(id: UUID(), at: t0 + 3 * minute, words: "Second", key: "", phase: .answered)
    let timeline = ThreadTimeline(
        entries: [before, first, second], lateReplies: { _ in [] }, opening: o,
        calendar: Calendar(identifier: .gregorian))
    let kinds = timeline.lines.map { line -> String in
        switch line {
        case .showEarlier: "earlier"
        case .mark(.day): "day"
        case .mark(.clock): "clock"
        case .opening: "opening"
        case .brought(let rows): "brought \(rows)"
        case .turn(let turn, _, _, let isApart): "\(turn.entry.words)\(isApart ? " apart" : "")"
        }
    }
    // His earlier turn waits behind Show earlier; Life brought d2 between his two turns of this sitting.
    #expect(kinds == ["earlier", "opening", "First", "brought [LifeThreadState.CardRow.ask(\"d2\")]", "Second apart"])
    #expect(timeline.latest == second.id && !timeline.isOpeningOnly)
}

// Regression case relaunch-five-minute-rule (6 Dec 2026): across a launch, only a sitting left within 5 minutes
// survives; at or past 5 minutes, or with no recorded leave, the screen opens clean with the same greeting history.
@Test func acrossLaunchRespectsTheFiveMinuteBoundary() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    o.take(try read([("d1", "agent question")], opening: ["d1"]), at: t0)
    // No recorded leave (first launch or crash): opens clean while keeping earlier greeting history.
    let unrecorded = o.acrossLaunch(at: t0 + minute)
    #expect(unrecorded.at == nil && unrecorded.parts.isEmpty && unrecorded.earlierGreetings == [t0])

    let left = t0 + 2 * minute
    o.left(at: left)
    let encoded = try JSONEncoder().encode(o)
    let decoded = try JSONDecoder().decode(OpeningScreen.self, from: encoded)

    // Within 5 minutes (4m 59s): sitting survives, and came(at:) resumes it without resetting.
    var within = decoded.acrossLaunch(at: left + OpeningScreen.cleanAfter - 1)
    let withinClean = within.came(at: left + OpeningScreen.cleanAfter - 1)
    #expect(!withinClean && within.at == t0 && within.leftAt == nil && within.rows(.now).top == ["d1"])

    // At the exact 5-minute boundary (300s): relaunch and in-process resume produce the exact same clean state.
    let atFive = left + OpeningScreen.cleanAfter
    var inProcess = o
    let inProcessClean = inProcess.came(at: atFive)
    var relaunched = decoded.acrossLaunch(at: atFive)
    #expect(relaunched.at == nil && relaunched.earlierGreetings == [t0])
    let relaunchedClean = relaunched.came(at: atFive)
    #expect(inProcessClean && relaunchedClean && relaunched == inProcess)

    // Woken in the background within 5 minutes, then opened in the foreground past 5 minutes: same clean state.
    var wokeEarlyOpenedLate = decoded.acrossLaunch(at: left + minute)
    let lateClean = wokeEarlyOpenedLate.came(at: atFive)
    #expect(lateClean && wokeEarlyOpenedLate == inProcess)

    // Revealed history after tapping Show earlier is identical whether the process stayed alive or relaunched.
    let calendar = Calendar(identifier: .gregorian)
    let entries = [
        ThreadEntry(id: UUID(), at: t0 - 10 * minute, words: "Earlier", key: "", phase: .answered),
        ThreadEntry(id: UUID(), at: t0 + minute, words: "In sitting", key: "", phase: .answered),
    ]
    let dates = entries.map { ($0.at, $0.timeZone) }
    inProcess.showEarlier(of: dates, calendar: calendar)
    relaunched.showEarlier(of: dates, calendar: calendar)
    let liveTimeline = ThreadTimeline(
        entries: entries, lateReplies: { _ in [] }, opening: inProcess, calendar: calendar)
    let relaunchedTimeline = ThreadTimeline(
        entries: entries, lateReplies: { _ in [] }, opening: relaunched, calendar: calendar)
    #expect(relaunchedTimeline.lines == liveTimeline.lines)
    #expect(relaunchedTimeline.lines.contains(.mark(.clock(t0))))
}

@MainActor @Test func relaunchFollowsTheFiveMinuteBoundaryAcrossPersistedCache() throws {
    let clock = Mutex(t0)
    let now: @Sendable () -> Date = { clock.withLock { $0 } }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    defer { cache.clear() }
    let life = FakeLife()
    let calendar = Calendar(identifier: .gregorian)
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    let wire = try decoder.decode(
        ThreadWireEntry.self,
        from: Data(
            #"{"id":1,"at":"\#(ISO8601DateFormatter().string(from: t0 + minute))","words":"What's next?","answer":"Your 3pm call.","handed":[],"reactions":[],"refs":[]}"#
                .utf8))

    // First launch: opens clean, takes opening rows, expands a section, and records a turn in this sitting.
    let first = LifeThread(api: life, cache: cache, now: now)
    #expect(first.came())
    first.takeOpening(try read([("d1", "agent question")], opening: ["d1"]), at: t0)
    first.showMore(.now)
    clock.withLock { $0 = t0 + minute }
    first.adopt([wire])
    let leftAt = t0 + 2 * minute
    clock.withLock { $0 = leftAt }
    first.left()
    // A second leave transition (inactive -> background) keeps the first leave timestamp.
    clock.withLock { $0 = leftAt + minute }
    first.left()
    #expect(first.opening.leftAt == leftAt)

    // Relaunch 4m 59s after the first leave (within 5 minutes): resumes the sitting and expanded section, scrolled
    // to the latest turn, and brings an ask from a newer cached read (e.g. silent push) exactly once.
    let soon = leftAt + OpeningScreen.cleanAfter - 1
    clock.withLock { $0 = soon }
    let resumed = LifeThread(api: life, cache: cache, now: now)
    #expect(!resumed.came())
    let newerRead = try read([("d1", "agent question"), ("d2", "agent question")], opening: ["d1", "d2"])
    let bringAt = max(soon, resumed.entries.last?.at ?? .distantPast)
    resumed.takeOpening(newerRead, at: bringAt)
    resumed.takeOpening(newerRead, at: bringAt)
    #expect(resumed.opening.at == t0 && resumed.opening.greeting == "Hi Kit!")
    #expect(resumed.opening.rows(.now).top == ["d1"] && resumed.opening.showsMore == [.now])
    #expect(resumed.opening.brought.map(\.ref) == ["d2"])
    let resumedTimeline = ThreadTimeline(
        entries: resumed.entries, lateReplies: resumed.lateReplies(to:), opening: resumed.opening, calendar: calendar)
    #expect(!resumedTimeline.isOpeningOnly)
    #expect(resumedTimeline.latest == resumed.entries.last?.id)
    #expect(resumed.scroll.move(latest: resumedTimeline.latest, frame: nil, viewport: 600)?.destination == .bottom)

    // Leave via switcher (inactive), then background 4 minutes later, then relaunch 2 minutes after that (6 minutes
    // after the first leave): consecutive leave transitions never extend the sitting, so it opens clean and collapses
    // expanded sections.
    let leftSwitcher = soon + minute
    clock.withLock { $0 = leftSwitcher }
    resumed.left()
    clock.withLock { $0 = leftSwitcher + 4 * minute }
    resumed.left()
    let afterSix = leftSwitcher + 6 * minute
    clock.withLock { $0 = afterSix }
    let clean = LifeThread(api: life, cache: cache, now: now)
    #expect(clean.came())
    #expect(clean.opening.at == afterSix && clean.opening.showsMore.isEmpty)
    let cleanTimeline = ThreadTimeline(
        entries: clean.entries, lateReplies: clean.lateReplies(to:), opening: clean.opening, calendar: calendar)
    #expect(cleanTimeline.isOpeningOnly && cleanTimeline.latest == nil && cleanTimeline.lines.first == .showEarlier)

    // Exact 5-minute boundary (300s) also opens clean.
    let leftExact = afterSix + minute
    clock.withLock { $0 = leftExact }
    clean.left()
    let atFive = leftExact + OpeningScreen.cleanAfter
    clock.withLock { $0 = atFive }
    let exactClean = LifeThread(api: life, cache: cache, now: now)
    #expect(exactClean.came() && exactClean.opening.at == atFive)

    // Unpair / new Life pairing clears the saved sitting so the next launch opens clean.
    exactClean.left()
    exactClean.startOver()
    let afterReset = LifeThread(api: life, cache: cache, now: now)
    #expect(afterReset.opening == OpeningScreen() && afterReset.came())
}
