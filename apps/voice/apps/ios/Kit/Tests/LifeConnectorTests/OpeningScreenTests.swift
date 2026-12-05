import Foundation
import Testing

@testable import LifeConnector

private let t0 = Date(timeIntervalSince1970: 1_795_111_200)
private let minute: TimeInterval = 60

/// A first page: `refs` as its asks, `opening` the refs of what waits on him now, `questions` Life's questions.
private func read(
    _ refs: [(String, String)], opening: [String], questions: [String] = [],
    state: (String) -> String = { _ in "needs_you" }
) throws -> ThreadRead {
    let items = refs.map { ref, group in
        #"{"kind":"ask","ref":"\#(ref)","state":"\#(state(ref))","isOpen":\#(state(ref) != "settled"),"card":{"ref":"\#(ref)","group":"\#(group)","title":"T","question":"Q","asker":"Life","options":[],"clips":[],"likelyPeople":[],"links":[]}}"#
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
        let names = { (rows: [AskRow]) in
            rows.map { row in
                switch row {
                case .ask(let ref): ref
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
            ("fix:a", "fix"), ("d1", "decision"), ("d2", "decision"), ("d3", "decision"),
            ("d4", "decision"), ("d5", "decision"), ("d6", "decision"), ("g1", "guessed person"),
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
    o.take(try read([("d1", "decision"), ("d2", "decision")], opening: ["d1", "d2"]), at: .now)
    // d1 answered: it leaves Life's opening, its row stays; LINE breaks meanwhile: its fix is brought, once.
    o.take(
        try read([("fix:line", "fix"), ("d1", "decision"), ("d2", "decision")], opening: ["fix:line", "d2"]), at: t0)
    #expect(o.rows(.now).top == ["d1", "d2"] && o.brought == [.init(ref: "fix:line", at: t0)])
    // A new ask: Life brings it to the bottom, once.
    o.take(try read([("d2", "decision"), ("d3", "decision")], opening: ["d2", "d3"]), at: t0)
    o.take(try read([("d2", "decision"), ("d3", "decision")], opening: ["d2", "d3"]), at: t0)
    #expect(o.brought.map(\.ref) == ["fix:line", "d3"])
    // The next opening starts over from Life's read.
    o.left(at: t0 + minute)
    o.came(at: t0 + 7 * minute)
    o.take(try read([("d2", "decision")], opening: ["d2"]), at: .now)
    #expect(o.rows(.now).top == ["d2"] && o.brought.isEmpty)
}

// Regression case home-lost-your-move (4 Dec 2026): a your move card opens his screen, but is never brought under his ask.
@Test func aYourMoveCardOpensTheScreenButIsNeverBrought() throws {
    var o = OpeningScreen()
    o.came(at: t0)
    o.take(try read([("move:m1/step", "your move"), ("d1", "decision")], opening: ["move:m1/step"]), at: t0)
    #expect(o.rows(.now).top == ["move:m1/step"])
    o.take(
        try read(
            [("move:m1/step", "your move"), ("move:m2/step", "your move"), ("d1", "decision")],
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
            [("d1", "decision"), ("g1", "guessed person"), ("v1", "voice"), ("v2", "voice")], opening: ["d1"],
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
    let one = AskRow.rows(of: ["g1"], ask: try read([("g1", "guessed person")], opening: []).ask)
    #expect(one == [.ask("g1")])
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
    o.take(try read([("d1", "decision")], opening: ["d1"]), at: t0)
    o.take(try read([("d1", "decision"), ("d2", "decision")], opening: ["d1", "d2"]), at: t0 + 2 * minute)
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
    #expect(kinds == ["earlier", "opening", "First", "brought [LifeConnector.AskRow.ask(\"d2\")]", "Second apart"])
    #expect(timeline.latest == second.id && !timeline.isOpeningOnly)
}
