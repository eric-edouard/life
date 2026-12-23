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
