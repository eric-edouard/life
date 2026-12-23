import Foundation
import Testing
import Wire
@testable import LifeWire

struct PersonNowTests {
    private let english = Locale(identifier: "en_GB")

    private func now(_ extra: String) throws -> PersonNow {
        try JSONDecoder.wire.decode(
            PersonNow.self,
            from: Data(
                #"{"ref":"person:test-ana","name":"Test Ana","kind":"person","situation":[{"cites":[],"markdown":"She bakes."}]\#(extra)}"#
                    .utf8))
    }

    private func top(rows: String = "", lately: String = "") -> String {
        #","personNow":{"headline":"The stall opens soon","text":"You met on Sunday.","rows":[\#(rows)],"lately":[\#(lately)]}"#
    }

    @Test func theTopOfAPageAndTheCountsAreRead() throws {
        let ana = try now(
            top(
                rows:
                    #"{"kind":"coming","date":"2026-12-26","title":"Lunch","text":"At noon"},{"kind":"todo","date":null,"title":"Send the photos","text":""},{"kind":"open","date":null,"title":"The keys","text":""},{"kind":"later","date":null,"title":"Something new","text":""}"#,
                lately: #"{"date":"2026-12-20","title":"The plan","text":"She showed you the plan."}"#)
                + #","exchangeCounts":{"firstAt":"2019-04-02T08:00:00.000Z","daysByYear":[{"year":2019,"days":12},{"year":2026,"days":48}]}"#
        )
        let read = try #require(ana.top)
        #expect(read.headline == "The stall opens soon" && read.text == "You met on Sunday.")
        #expect(read.rows.map { $0.label(locale: english) } == ["26 Dec", "To do", "Open", "Open"])
        #expect(read.rows.first?.spoken(locale: english) == "Saturday 26 December. Lunch. At noon")
        #expect(read.lately.map { $0.date.number(locale: english) } == ["20"])
        #expect(!read.spansMonths)
        #expect(ana.exchangeCounts?.daysByYear.map(\.days) == [12, 48])
        #expect(ana.exchangeCounts?.firstAt == Date(timeIntervalSince1970: 1_554_192_000))
    }

    @Test(arguments: [(#","isPrivate":true"#, true), (#","isPrivate":false"#, false), ("", true)])
    func aDayIsPrivateUnlessItSaysNot(said: String, isPrivate: Bool) throws {
        let ana = try now(top(lately: #"{"date":"2026-12-20","title":"The plan","text":"You argued."\#(said)}"#))
        let read = try #require(ana.top)
        let day = try #require(read.lately.first)
        #expect(day.isPrivate == isPrivate)
        #expect(day.spoken(isCovered: true, locale: english) == "Sunday 20 December. Private, tap to show")
        #expect(day.spoken(isCovered: false, locale: english) == "Sunday 20 December. The plan. You argued.")
    }

    @Test func daysInTwoMonthsShowTheirMonth() throws {
        let ana = try now(
            top(
                lately:
                    #"{"date":"2026-12-02","title":"A","text":""},{"date":"2026-11-28","title":"B","text":""}"#))
        let read = try #require(ana.top)
        #expect(read.spansMonths)
        #expect(read.lately.map { $0.date.month(locale: english) } == ["Dec", "Nov"])
    }

    @Test(arguments: [
        "", #","personNow":null,"exchangeCounts":null"#,
        #","personNow":{"headline":7},"exchangeCounts":{"daysByYear":"many"}"#,
        #","personNow":{"headline":"H","text":"T","rows":[],"lately":[{"date":"soon","title":"A","text":""}]}"#,
    ])
    func withoutThemOrMalformedTheTextStillReads(extra: String) throws {
        let ana = try now(extra)
        #expect(ana.top == nil && ana.exchangeCounts == nil)
        #expect(ana.situation.map(\.markdown) == ["She bakes."])
    }

    private static let picture =
        #""picture":{"title":"Where you sold jam","caption":"Higher is later","html":"<div>2024</div>"}"#
    private static let about =
        #""about":{"title":"Turns up with the pan","lines":[{"title":"Lends her van","text":"Without being asked."}],"quote":{"text":"rich in eel, poor in sleep","by":"Test Ana","at":"2024-06-08"}}"#
    private static let years =
        #""years":[{"from":2026,"to":2026,"text":"The stall."},{"from":2019,"to":2021,"text":"Small fairs."}]"#

    private func portrait(_ parts: String..., since: String = "2026-12-01T03:00:00.000Z") throws -> PersonNow {
        let shown = (parts + [#""shownSince":"\#(since)""#]).joined(separator: ",")
        return try now(
            #","portrait":{\#(shown)},"exchangeCounts":{"firstAt":"2019-04-02T08:00:00.000Z","daysByYear":[{"year":2019,"days":12},{"year":2021,"days":3},{"year":2026,"days":1}]}"#
        )
    }

    @Test func aPortraitIsReadWithTheDaysOfItsYears() throws {
        let ana = try portrait(Self.picture, Self.about, Self.years)
        let read = try #require(ana.portrait)
        #expect(read.picture?.title == "Where you sold jam" && read.picture?.visual?.html == "<div>2024</div>")
        #expect(read.about?.lines.map(\.title) == ["Lends her van"])
        #expect(read.about?.quote?.source(locale: english) == "Test Ana, 8 Jun 2024")
        #expect(read.years.map(\.label) == ["2026", "2019–2021"])
        #expect(read.years.map { ana.daysInTouch(in: $0) } == ["1 day", "15 days"])
        let uncounted = try now(#","portrait":{\#(Self.years),"shownSince":"a"}"#)
        #expect(uncounted.portrait?.years.first.flatMap { uncounted.daysInTouch(in: $0) } == nil)
    }

    @Test func aPartThatIsAbsentOrMalformedLosesNoOther() throws {
        let noPicture = try #require(
            try portrait(
                #""picture":null"#, #""about":{"title":"T","lines":[],"quote":null}"#, Self.years
            ).portrait)
        #expect(noPicture.picture == nil && noPicture.about?.quote == nil && noPicture.years.count == 2)
        let broken = try #require(try portrait(Self.picture, #""about":7"#, #""years":"many""#).portrait)
        #expect(broken.picture != nil && broken.about == nil && broken.years.isEmpty)
        for extra in ["", #","portrait":null"#, #","portrait":{"years":[]}"#, #","portrait":"soon""#] {
            let ana = try now(extra)
            #expect(ana.portrait == nil && ana.situation.map(\.markdown) == ["She bakes."])
        }
    }

    @Test func anOpenPageKeepsItsPortraitUntilItIsHidden() throws {
        let first = try portrait(Self.years).portrait
        let redrawn = try portrait(Self.about).portrait
        let afterHiding = try portrait(Self.about, since: "2026-12-02T03:00:00.000Z").portrait
        var page = PortraitOpening()
        #expect(page.showing(first) == first)
        page.take(first)
        // A newer one waits for the next opening.
        page.take(redrawn)
        #expect(page.showing(redrawn) == first)
        // Hidden, it goes at once and nothing takes its place while he reads.
        #expect(page.showing(nil) == nil && page.showing(afterHiding) == nil)
        page.take(nil)
        #expect(page.showing(first) == nil)
        // Opened with none: one drawn meanwhile waits too.
        var empty = PortraitOpening()
        empty.take(nil)
        #expect(empty.showing(first) == nil)
    }

    @Test func theTopHoldsTheFirstWordsOfHisNoteAndTheRestStandsBelow() {
        func party(_ line: String?) -> Party {
            Party(ref: "person:test-ana", name: "Test Ana", kind: .person, line: line, picture: nil)
        }
        for note in [
            "aunt; lives in Porto; does not speak to Ben", "aunt, lives in Porto", "aunt (mother's side)",
            "aunt — confirm", "aunt—confirm", "aunt - divorced", "aunt – divorced", "aunt. Was ill in 2024",
            "aunt: owes you money", "aunt [private]", "aunt/godmother", "aunt\nowes you money",
        ] {
            #expect(party(note).shortLine == "aunt" && party(note).lineBelow == note)
        }
        #expect(party("co-founder").shortLine == "co-founder")
        #expect(party("teak supplier").shortLine == "teak supplier" && party("teak supplier").lineBelow == nil)
        #expect(party(nil).shortLine == nil && party(nil).lineBelow == nil)
    }

    @Test func theFactsLineSaysWhatIsKnownAndTheDetailsDontRepeatIt() throws {
        let ana = try now(
            #","details":[{"from":"truth","kind":"birthday","text":"1992-03-14","next":{"age":35,"day":"2027-03-14","left":81}},{"from":"contacts","kind":"home","text":"7 rue Basse, France"},{"from":"contacts","kind":"home","text":"12 rue Neuve, 44000 Nantes, France (Home)","city":"Nantes"},{"from":"contacts","kind":"work","text":"Baker"}],"exchangeCounts":{"firstAt":"2019-04-02T08:00:00.000Z","daysByYear":[]}"#
        )
        #expect(
            ana.facts(locale: english, timeZone: .gmt)
                == "Age 34, birthday 14 March · Nantes · In touch since 2019")
        #expect(
            ana.detailsBelow.map(\.text) == [
                "7 rue Basse, France", "12 rue Neuve, 44000 Nantes, France (Home)", "Baker",
            ])
        // No city known: no home there, and the address stays below.
        let street = try now(#","details":[{"from":"contacts","kind":"home","text":"7 rue Basse, France"}]"#)
        #expect(street.facts() == nil)
        #expect(street.detailsBelow.map(\.text) == ["7 rue Basse, France"])
        // The day itself, then a birthday without its year.
        let today = try now(
            #","details":[{"from":"truth","kind":"birthday","text":"1992-03-14","next":{"age":35,"day":"2027-03-14","left":0}}]"#
        )
        #expect(today.facts(locale: english) == "Age 35, birthday 14 March")
        let noYear = try now(
            #","details":[{"from":"contacts","kind":"birthday","text":"--03-14","next":{"age":null,"day":"2027-03-14","left":81}}]"#
        )
        #expect(noYear.facts(locale: english) == "Birthday 14 March")
        #expect(try now("").facts() == nil)
    }
}
