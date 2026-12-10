import Foundation
import Testing

import Wire

// "Say hi to Kit": each word's length counts the spacing before it.
private let text = "Say hi to Kit"
private let words: [[Int64]] = [[0, 300, 3], [400, 600, 3], [700, 800, 3], [900, 1200, 4]]

@Test func wordsHaveTheirRangeWithoutTheSpacing() {
    #expect(
        words.ranges(in: text) == [
            NSRange(location: 0, length: 3), NSRange(location: 4, length: 2),
            NSRange(location: 7, length: 2), NSRange(location: 10, length: 3),
        ])
}

@Test func theSpokenWordIsTheLastBegun() {
    #expect(words.spokenIndex(at: -1) == nil)
    #expect(words.spokenIndex(at: 0) == 0)
    #expect(words.spokenIndex(at: 650) == 1)
    #expect(words.spokenIndex(at: 9_999) == 3)
}

@Test func wordsThatDontCoverTheTextAreNone() {
    #expect(words.ranges(in: "Say hi") == nil)
    #expect(words.ranges(in: "Say hi to Kit, then") == nil)
    #expect(words.dropLast().ranges(in: text) == nil)
    #expect([[0, 100]].ranges(in: "Say") == nil)
}

@Test func aNegativeLengthIsRefused() {
    #expect([[0, 300, 5], [400, 600, -2]].ranges(in: "Say") == nil)
}

@Test func aWireDateReadsWithOrWithoutMillisecondsRoundedToTheMillisecond() throws {
    #expect(Date(wire: "2026-12-08T10:00:00.123Z")?.timeIntervalSince1970 == 1_796_724_000.123)
    #expect(Date(wire: "2026-12-08T10:00:00Z")?.timeIntervalSince1970 == 1_796_724_000)
    #expect(Date(wire: "yesterday") == nil)
    struct At: Decodable { var at: Date }
    let at = try JSONDecoder.wire.decode(At.self, from: Data(#"{"at":"2026-12-08T10:00:00.123Z"}"#.utf8)).at
    #expect(at.timeIntervalSince1970 == 1_796_724_000.123)
    #expect(Date(timeIntervalSince1970: 1_796_724_000).formatted(.wire) == "2026-12-08T10:00:00.000Z")
}

@Test internal func plainDecodersKeepFoundationDefaultsAndDoNotShareConfiguration() throws {
    struct Kept: Decodable { let date: Date; let name: String }
    let json: Data = .init(#"{"date":0,"name":"Kept"}"#.utf8)
    let changed: JSONDecoder = .json(keyDecodingStrategy: .convertFromSnakeCase)
    changed.dateDecodingStrategy = .iso8601
    let plain: JSONDecoder = .json()
    let kept: Kept = try plain.decode(Kept.self, from: json)
    #expect(kept.date == Date(timeIntervalSinceReferenceDate: 0))
    #expect(kept.name == "Kept")
    struct Camel: Decodable { let fullName: String }
    #expect(throws: DecodingError.self) {
        try plain.decode(Camel.self, from: Data(#"{"full_name":"Kept"}"#.utf8))
    }
    #expect(try changed.decode(Camel.self, from: Data(#"{"full_name":"Kept"}"#.utf8)).fullName == "Kept")
}
