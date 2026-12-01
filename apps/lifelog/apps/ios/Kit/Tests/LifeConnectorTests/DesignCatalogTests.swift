import Foundation
import LifeConnector
import Testing

@Test func designCatalogRejectsBadOrIncompatibleValues() throws {
    var basics = DesignCatalog.builtIn.basics
    #expect(basics["greeting.size"] == "64")
    #expect(basics["answer.heading2.size"] == "32")
    #expect(basics["answer.heading3.size"] == "24")

    func wire(_ values: [String: String]) throws -> String {
        String(
            decoding: try JSONSerialization.data(withJSONObject: ["version": "test", "basics": values]), as: UTF8.self)
    }
    basics["answer.body.size"] = "26"
    basics["owner.background"] = "#ABCDEF/#123456"
    let read = try DesignCatalog.parsed(wire(basics))
    #expect(read.number("answer.body.size") == 26)
    #expect(read.isUnchanged(by: #"{"version":"test","unchanged":true}"#))
    for value in ["99", "NaN", "", "0x20"] {
        basics["answer.body.size"] = value
        #expect(throws: (any Error).self) { try DesignCatalog.parsed(wire(basics)) }
    }
    basics["answer.body.size"] = "21"
    basics["owner.background"] = "#ABCDEF"
    #expect(throws: (any Error).self) { try DesignCatalog.parsed(wire(basics)) }
    basics["owner.background"] = "none"
    basics.removeValue(forKey: "owner.alignment")
    #expect(throws: (any Error).self) { try DesignCatalog.parsed(wire(basics)) }
}

@Test func aFailedOrBadReadOfTheDesignCatalogKeepsTheLastGoodValues() throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "design-\(UUID())"))
    defer { cache.clear() }
    let key = DesignCatalog.cacheKey(clientID: "client-a")
    var basics = DesignCatalog.builtIn.basics
    basics["answer.body.size"] = "26"
    cache.store(
        String(
            decoding: try JSONSerialization.data(withJSONObject: ["version": "1", "basics": basics]),
            as: UTF8.self), key: key)

    // Cold start with another pairing never reads this one's catalog.
    #expect(cache.load(DesignCatalog.cacheKey(clientID: "client-b")) == nil)
    // A cold start, and every read that answers: what was kept.
    let kept = try #require(cache.load(key))
    var read = ReadState<DesignCatalog>()
    read.apply(.succeeded(try DesignCatalog.parsed(kept.text), kept.at))
    #expect(read.value?.number("answer.body.size") == 26)

    // A read that answers values this build cannot use is refused, and what was kept is still the good one.
    let outOfBounds = String(
        decoding: try JSONSerialization.data(
            withJSONObject: ["version": "1", "basics": basics.merging(["answer.body.size": "99"]) { _, new in new }]),
        as: UTF8.self)
    #expect(throws: (any Error).self) { try DesignCatalog.parsed(outOfBounds) }
    #expect(try DesignCatalog.parsed(#require(cache.load(key)).text).number("answer.body.size") == 26)

    // A read that fails, and one out of reach, leave the last good one on screen as stale.
    for failure in [MCPError.unreachable, .failed("Life's answer was not what this app reads.")] {
        read.apply(.started)
        read.apply(.failed(failure))
        #expect(read.value?.number("answer.body.size") == 26)
        #expect(read.shown().onScreen?.number("answer.body.size") == 26)
    }
}
