import Foundation
import Testing
import Wire
@testable import LifeWire

struct PersonNowTests {
    private func now(_ extra: String) throws -> PersonNow {
        try JSONDecoder.wire.decode(
            PersonNow.self,
            from: Data(
                #"{"ref":"person:test-ana","name":"Test Ana","kind":"person","situation":[{"cites":[],"markdown":"She bakes."}]\#(extra)}"#
                    .utf8))
    }

    @Test func aPersonsDrawingAndCountsAreRead() throws {
        let ana = try now(
            #","visual":{"html":"<p>The stall</p>","fallback":"The stall"},"exchangeCounts":{"firstAt":"2019-04-02T08:00:00.000Z","daysByYear":[{"year":2019,"days":12},{"year":2026,"days":48}]}"#
        )
        #expect(ana.visual?.html == "<p>The stall</p>")
        #expect(ana.exchangeCounts?.daysByYear.map(\.year) == [2019, 2026])
        #expect(ana.exchangeCounts?.daysByYear.map(\.days) == [12, 48])
        #expect(ana.exchangeCounts?.firstAt == Date(timeIntervalSince1970: 1_554_192_000))
    }

    @Test(arguments: [
        "", #","visual":null,"exchangeCounts":null"#, #","visual":{"html":7},"exchangeCounts":{"daysByYear":"many"}"#,
    ])
    func withoutThemOrMalformedTheTextStillReads(extra: String) throws {
        let ana = try now(extra)
        #expect(ana.visual == nil && ana.exchangeCounts == nil)
        #expect(ana.situation.map(\.markdown) == ["She bakes."])
    }
}
